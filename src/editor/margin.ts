import { Notice, editorInfoField, type TFile } from "obsidian";
import { Result } from "better-result";
import type { Text } from "@codemirror/state";
import { EditorView, PluginValue, ViewPlugin } from "@codemirror/view";
import { ParsedComment, TextRange } from "../format/types";
import { anchorRange, hasMarginAnchor } from "../format/parse";
import { isCodeComment, resolveCodeAnchor } from "../format/code-anchor";
import { commentField } from "./state";
import { setActiveTableComment, tableCellsForRanges, tableCommentAtPoint } from "./table-highlights";
import { AnchorDamage, anchorDamage } from "./anchor-repair";
import { commentConfig } from "./config";
import { Draft, activateDraft, clearDraft, draftField } from "./draft";
import { Card, CardCallbacks, CardView } from "../ui/card";
import { cardSignature } from "../ui/card-format";
import {
	addComment,
	appendReply,
	deleteComment,
	deleteEntry,
	editEntry,
	repairAnchors,
	setResolved,
	toggleReaction,
} from "./commands";
import { closestSpanId, spanSelector } from "../util/css";
import { stackTops } from "../ui/stack";
import { CARD_GAP, FLASH_MS } from "../ui/constants";
import { buildDraftComposer } from "../ui/draft-composer";
import { EmptySubmitAction } from "../ui/draft-behavior";
import type { AutosaveDraft } from "../comment-autosave";

/** Key for the draft composer's anchor in the table-cell lookup. */
const DRAFT_ANCHOR = "draft:composer";

/** Editor-margin writes go through a live CodeMirror view (no I/O), so the only
 *  failure is a compute error — surface it as a notice rather than swallowing it. */
const notifyErr = <T>(result: Result<T, string>): Result<T, string> => {
	if (result.isErr()) new Notice(`Couldn't save the comment: ${result.error}`);
	return result;
};
/**
 * Renders the floating right-margin column: one card per comment, vertically
 * aligned to its anchor line, with a stacking pass so cards never overlap.
 */
class MarginView implements PluginValue {
	private container: HTMLElement;
	private cards = new Map<string, Card>();
	private activeId: string | null = null;
	private draftEl: HTMLElement | null = null;
	private draftId: string | undefined;
	private draftSave: AutosaveDraft | undefined;
	private file: TFile | null = null;
	private setDraftEmptyAction: ((action: EmptySubmitAction) => void) | null = null;
	private draftFocused = false;
	private draftOutside: ((e: MouseEvent) => void) | null = null;
	private cb: CardCallbacks;
	private scrollHandler = () => this.requestReposition();
	private resizeObserver: ResizeObserver;
	private animFrames = 0;
	private animatingLoop = false;
	private destroyed = false;
	/** Broken anchors and the document they were found in. Only an edit can change
	 *  them, while reconcile runs on every cursor move and scroll too. */
	private brokenAnchors: { doc: Text; damage: Map<string, AnchorDamage> } | null = null;

	constructor(private view: EditorView) {
		this.file = this.currentFile();
		this.container = view.dom.createDiv("doc-comment-margin");
		// The container lives inside .cm-editor, so CodeMirror would otherwise
		// intercept clicks/keystrokes meant for our textareas and buttons. Stop
		// those events at the container so our inputs behave like normal inputs.
		const stop = (e: Event) => e.stopPropagation();
		for (const type of [
			"mousedown",
			"mouseup",
			"click",
			"dblclick",
			"keydown",
			"keyup",
			"input",
			"beforeinput",
			"paste",
			"cut",
			"contextmenu",
		]) {
			this.container.addEventListener(type, stop);
		}
		this.cb = {
			getAuthor: () => view.state.facet(commentConfig).author(),
			onHover: (id, active) => this.setActive(active ? id : null),
			onClickAnchor: (id) => this.flashAnchor(id),
			onResize: () => this.reposition(),
			animateLayout: () => this.animateLayout(),
			revealComposer: (id) => this.revealComposer(id),
			reply: (id, text) => notifyErr(appendReply(view, id, text, this.cb.getAuthor())),
			setResolved: (id, resolved) => notifyErr(setResolved(view, id, resolved)),
			remove: (id) => notifyErr(deleteComment(view, id)),
			editEntry: (id, index, text) => notifyErr(editEntry(view, id, index, text)),
			deleteEntry: (id, index) => notifyErr(deleteEntry(view, id, index)),
			toggleReaction: ({ id, entry, emoji }) =>
				notifyErr(toggleReaction({ view, id, entry, emoji, author: this.cb.getAuthor() })),
			openInSidebar: (id) => view.state.facet(commentConfig).openInSidebar?.(id),
			repairAnchor: (id) => notifyErr(repairAnchors(view, new Set([id]))),
		};

		view.scrollDOM.addEventListener("scroll", this.scrollHandler, { passive: true });
		this.resizeObserver = new ResizeObserver(() => this.requestReposition());
		this.resizeObserver.observe(view.scrollDOM);
		view.contentDOM.addEventListener("mousedown", this.onContentMouseDown);
		view.contentDOM.addEventListener("mouseover", this.onContentMouseOver);
		view.contentDOM.addEventListener("mouseout", this.onContentMouseOut);
		view.contentDOM.addEventListener("mousemove", this.onContentMouseMove);

		this.reconcile();
		this.requestReposition();
	}

	update(): void {
		const file = this.currentFile();
		if (file !== this.file) {
			this.syncDraftEl(null);
			for (const card of this.cards.values()) {
				card.destroy();
				card.el.remove();
			}
			this.cards.clear();
			this.file = file;
		}
		// Reconcile (pure DOM — safe during the update cycle), then schedule the
		// geometry-dependent reposition for the measure phase. coordsAtPos throws if
		// called during an update/construction, so positioning MUST go through
		// requestMeasure. The key also coalesces bursts into one measure per frame.
		this.syncDraftEl(this.view.state.field(draftField, false) ?? null);
		this.updateAutosaveAnchor();
		this.reconcile();
		this.requestReposition();
	}

	private requestReposition(): void {
		this.view.requestMeasure({ key: this, read: () => this.reposition() });
	}

	/** Drive the stacking for a few frames so neighbors follow a card's open/close
	 *  height animation smoothly (vs. snapping to the final layout). */
	private animateLayout(): void {
		this.animFrames = 14;
		this.reposition();
		if (this.animatingLoop) return;
		this.animatingLoop = true;
		const tick = (): void => {
			this.reposition();
			if (this.animFrames-- > 0) {
				window.requestAnimationFrame(tick);
			} else {
				this.animatingLoop = false;
			}
		};
		window.requestAnimationFrame(tick);
	}

	destroy(): void {
		void this.draftSave?.flush();
		this.destroyed = true;
		this.view.scrollDOM.removeEventListener("scroll", this.scrollHandler);
		this.resizeObserver.disconnect();
		this.view.contentDOM.removeEventListener("mousedown", this.onContentMouseDown);
		this.view.contentDOM.removeEventListener("mouseover", this.onContentMouseOver);
		this.view.contentDOM.removeEventListener("mouseout", this.onContentMouseOut);
		this.view.contentDOM.removeEventListener("mousemove", this.onContentMouseMove);
		this.removeDraftOutside();
		for (const card of this.cards.values()) card.destroy();
		this.cards.clear();
		this.container.remove();
	}

	private comments(): ParsedComment[] {
		const cfg = this.view.state.facet(commentConfig);
		// When the sidebar panel is open the comments live there, so the inline
		// column steps aside (no cards, no reserved width). Highlights persist —
		// they're keyed on `dc-highlights`, which follows Show highlights.
		if (!cfg.showComments() || cfg.sidebarOpen()) return [];
		const fv = this.view.state.field(commentField, false);
		if (!fv) return [];
		// Resolved cards stay in the DOM and are hidden via a container class, so
		// toggling visibility never requires rebuilding the editor.
		return fv.comments.filter((c) => hasMarginAnchor(c) && c.id !== this.draftSave?.id);
	}

	private currentFile(): TFile | null {
		return (editorInfoField && this.view.state.field(editorInfoField, false)?.file) ?? null;
	}

	private reconcile(): void {
		const comments = this.comments();
		const present = new Set(comments.map((c) => c.id));

		for (const [id, card] of this.cards) {
			if (!present.has(id)) {
				card.destroy();
				card.el.remove();
				this.cards.delete(id);
				if (this.activeId === id) this.activeId = null;
			}
		}

		const cardView = this.cardView();
		const colors = this.view.state.field(commentField, false)?.highlightColors;
		const damage = comments.length > 0 ? this.anchorDamage() : new Map<string, AnchorDamage>();
		for (const c of comments) {
			const existing = this.cards.get(c.id);
			if (!existing) {
				const card = new Card(c, this.cb, cardView);
				card.setHighlightColor(colors?.get(c.id) ?? null);
				this.cards.set(c.id, card);
				this.container.appendChild(card.el);
				card.setAnchorDamage(damage.get(c.id) ?? null);
			} else {
				if (existing.signature !== cardSignature(c)) existing.update(c);
				existing.refreshAuthorColors();
				existing.setHighlightColor(colors?.get(c.id) ?? null);
				existing.refreshExpanded();
				existing.setAnchorDamage(damage.get(c.id) ?? null);
			}
		}
	}

	private anchorDamage(): Map<string, AnchorDamage> {
		const doc = this.view.state.doc;
		if (this.brokenAnchors?.doc === doc) return this.brokenAnchors.damage;
		const comments = this.view.state.field(commentField, false)?.comments ?? [];
		this.brokenAnchors = { doc, damage: anchorDamage(doc.toString(), comments) };
		return this.brokenAnchors.damage;
	}

	private cardView(): CardView {
		const cfg = this.view.state.facet(commentConfig);
		// Resolve links/embeds in comment text against THIS editor's file, not the
		// workspace-active one (wrong in a background split pane).
		return {
			app: cfg.app,
			sourcePath: () => this.file?.path ?? "",
			collapsible: true,
			expanded: cfg.expandCards,
			colorForAuthor: cfg.colorForAuthor,
			autosave: cfg.autosave && this.file ? { store: cfg.autosave, file: this.file } : undefined,
		};
	}

	private reposition(): void {
		if (this.destroyed) return;
		// dc-has / dc-highlights / dc-hide-resolved now live on the .cm-editor element
		// (editorLayoutField → editorAttributes), so the stylesheet caps the text
		// column with plain descendant selectors — no :has(), nothing to toggle on our
		// own container here.
		const draft = this.view.state.field(draftField, false) ?? null;
		this.syncDraftEl(draft);

		const editorTop = this.view.dom.getBoundingClientRect().top;
		// Gather geometry (reads) first, then write every top in one pass — cards are
		// absolutely positioned, so a top write can't change any height.
		const placements: Array<{ el: HTMLElement; top: number; height: number }> = [];

		// Live Preview renders a whole table as ONE block widget, and coordsAtPos
		// reports that widget's rect for every position inside it — so measuring a
		// table anchor that way piles every card in the table onto its top edge
		// (issue #79). Where the anchor resolves to a rendered cell, measure the
		// cell; everywhere else coordsAtPos is still the right answer.
		const place = (el: HTMLElement, pos: number, cell: HTMLElement | undefined) => {
			const rect = cell?.getBoundingClientRect() ?? this.view.coordsAtPos(pos);
			if (!rect) {
				el.addClass("dc-offscreen");
				return;
			}
			el.removeClass("dc-offscreen");
			if (el.offsetHeight === 0) return; // hidden (e.g. resolved)
			placements.push({ el, top: rect.top - editorTop, height: el.offsetHeight });
		};

		const doc = this.view.state.doc.toString();
		const comments = this.comments();
		const anchors = new Map(
			comments.flatMap((c): Array<[string, TextRange]> => {
				// A code comment's card aligns to its target line, not the block top.
				const range = isCodeComment(c) ? resolveCodeAnchor(doc, c) : anchorRange(c);
				return range ? [[c.id, range]] : [];
			}),
		);
		// Comment ids are alphanumeric, so this key can never collide with one.
		if (draft) anchors.set(DRAFT_ANCHOR, { from: draft.from, to: draft.to });
		const cells = tableCellsForRanges(this.view, doc, anchors);

		for (const c of comments) {
			const card = this.cards.get(c.id);
			if (!card) continue;
			const range = anchors.get(c.id);
			if (range) place(card.el, range.from, cells.get(c.id));
			else card.el.addClass("dc-offscreen"); // orphaned (e.g. the commented code changed)
		}

		if (draft && this.draftEl) {
			const pos =
				draft.passive && draft.from < this.view.viewport.from
					? this.view.state.selection.main.head
					: draft.from;
			place(this.draftEl, pos, cells.get(DRAFT_ANCHOR));
		}

		const tops = stackTops(placements, CARD_GAP);
		placements.forEach((p, i) => p.el.setCssStyles({ top: `${tops[i]}px` }));
	}

	/** Create/remove the transient "new comment" composer card. */
	private syncDraftEl(draft: Draft | null): void {
		if (this.draftEl && (!draft || draft.id !== this.draftId)) {
			void this.draftSave?.flush();
			this.draftSave = undefined;
			this.draftEl.remove();
			this.draftEl = null;
			this.setDraftEmptyAction = null;
			this.removeDraftOutside();
		}
		if (draft && !this.draftEl) {
			this.draftId = draft.id;
			this.draftEl = this.buildDraftEl();
			this.container.appendChild(this.draftEl);
			this.draftFocused = false;
			this.draftEl.addEventListener("focusin", () => {
				if (!this.view.state.field(draftField, false)?.passive) return;
				this.draftFocused = true;
				this.view.dispatch({ effects: activateDraft.of(null) });
			});
			// Click away from an empty draft dismisses it (Notion behavior).
			this.draftOutside = (e: MouseEvent) => {
				if (!this.draftEl || this.draftEl.contains(e.target as Node)) return;
				const ta = this.draftEl.querySelector("textarea");
				if (ta instanceof HTMLTextAreaElement && !ta.disabled && ta.value.trim() === "") {
					this.view.dispatch({ effects: clearDraft.of(null) });
				}
			};
			this.view.dom.ownerDocument.addEventListener("mousedown", this.draftOutside, true);
		}
		if (draft && this.draftEl) this.setDraftEmptyAction?.(this.emptyAction(draft));
		if (draft && !draft.passive && this.draftEl && !this.draftFocused) {
			this.draftFocused = true;
			const el = this.draftEl;
			window.setTimeout(() => {
				if (this.draftEl === el) el.querySelector("textarea")?.focus({ preventScroll: true });
			}, 0);
		}
	}

	private removeDraftOutside(): void {
		if (this.draftOutside) {
			this.view.dom.ownerDocument.removeEventListener("mousedown", this.draftOutside, true);
			this.draftOutside = null;
		}
	}

	private buildDraftEl(): HTMLElement {
		const cfg = this.view.state.facet(commentConfig);
		const initialDraft = this.view.state.field(draftField, false);
		if (cfg.autosave && initialDraft && this.file) {
			this.draftSave = cfg.autosave.newComment(
				this.file,
				this.cb.getAuthor(),
				{
					from: initialDraft.from,
					to: initialDraft.to,
					quote: this.view.state.sliceDoc(initialDraft.from, initialDraft.to),
				},
				initialDraft.targetHighlightId,
				initialDraft.id,
			);
		}
		// Editor path: offsets come live from draftField (mapped through every edit),
		// so no stale-offset verification is needed here.
		const { el, setEmptyAction } = buildDraftComposer({
			emptyAction: initialDraft ? this.emptyAction(initialDraft) : "none",
			autosave: this.draftSave,
			beforeInput: () => this.updateAutosaveAnchor(),
			onSaved: () => {
				if (el === this.draftEl && !this.destroyed) this.view.dispatch({ effects: clearDraft.of(null) });
			},
			onCancel: () => this.view.dispatch({ effects: clearDraft.of(null) }),
			onSubmit: (text) => {
				const draft = this.view.state.field(draftField, false);
				if (!draft) return Result.err("The comment draft no longer exists.");
				const result = notifyErr(
					addComment(
						this.view,
						draft.from,
						draft.to,
						text,
						this.cb.getAuthor(),
						undefined,
						cfg.allowEmptyComments(),
						draft.targetHighlightId,
					),
				);
				if (result.isOk()) this.view.dispatch({ effects: clearDraft.of(null) });
				return result.map(() => undefined);
			},
		});
		this.setDraftEmptyAction = setEmptyAction;
		return el;
	}

	private updateAutosaveAnchor(): void {
		const draft = this.view.state.field(draftField, false);
		if (this.draftSave && draft && this.currentFile() === this.file) {
			const { from, to } = draft;
			this.draftSave.updateAnchor({ from, to, quote: this.view.state.sliceDoc(from, to) });
		}
	}

	private emptyAction(draft: Draft): EmptySubmitAction {
		if (draft.targetHighlightId) return "remove";
		return this.view.state.facet(commentConfig).allowEmptyComments() ? "highlight" : "none";
	}

	private setActive(id: string | null): void {
		if (this.activeId === id) return;
		if (this.activeId) {
			this.cards.get(this.activeId)?.setActive(false);
			this.markHighlight(this.activeId, false);
		}
		this.activeId = id;
		if (id) {
			this.cards.get(id)?.setActive(true);
			this.markHighlight(id, true);
		}
		// Text inside a Live-Preview table is painted with the CSS Custom Highlight
		// API, which has no element to carry `is-active` — the painter re-registers
		// the range under its active name instead.
		setActiveTableComment(this.view, id);
	}

	private markHighlight(id: string, active: boolean): void {
		const spans = this.view.contentDOM.querySelectorAll(spanSelector(id));
		spans.forEach((s) => s.classList.toggle("is-active", active));
	}

	/** Clicking a margin card flashes its highlighted text. No document scroll: the
	 *  card is already aligned to its text, so scrolling the doc was pure disruption. */
	private flashAnchor(id: string): void {
		this.setActive(id);
		const span = this.view.contentDOM.querySelector(spanSelector(id));
		if (!span) return;
		span.classList.add("dc-flash");
		window.setTimeout(() => span.classList.remove("dc-flash"), FLASH_MS);
	}

	/** Scroll the editor the minimum needed to bring a just-opened reply composer
	 *  fully into view — without the jump-to-anchor that felt jarring. */
	private revealComposer(id: string): void {
		const card = this.cards.get(id);
		if (!card) return;
		this.view.requestMeasure({
			read: () => {
				const box = card.el.querySelector(".dc-field--composer");
				if (!(box instanceof HTMLElement)) return 0;
				const c = box.getBoundingClientRect();
				const s = this.view.scrollDOM.getBoundingClientRect();
				if (c.bottom > s.bottom) return c.bottom - s.bottom + 12;
				if (c.top < s.top) return c.top - s.top - 12;
				return 0;
			},
			write: (delta) => {
				if (delta) this.view.scrollDOM.scrollTop += delta;
			},
		});
	}

	private onContentMouseDown = (e: MouseEvent): void => {
		const id = closestSpanId(e.target) ?? this.tableIdAt(e);
		if (!id) return;
		this.setActive(id);
		if (e.button === 0) this.view.state.facet(commentConfig).onHighlightClick?.(id);
	};

	private onContentMouseOver = (e: MouseEvent): void => {
		const id = closestSpanId(e.target);
		if (id) this.setActive(id);
	};

	/** A table cell is usually one text node, so `mouseover` never fires as the
	 *  pointer crosses into the commented words inside it. Track the pointer while
	 *  it is over a table and hit-test the painted ranges directly. */
	private onContentMouseMove = (e: MouseEvent): void => {
		if (!(e.target instanceof Element) || !e.target.closest(".cm-table-widget")) return;
		this.setActive(this.tableIdAt(e));
	};

	private tableIdAt(e: MouseEvent): string | null {
		if (!(e.target instanceof Element) || !e.target.closest(".cm-table-widget")) return null;
		return tableCommentAtPoint(this.view, e.clientX, e.clientY);
	}

	private onContentMouseOut = (e: MouseEvent): void => {
		// A table widget counts as one hover region: its highlights are painted
		// ranges rather than elements, so leaving the table is what ends the hover.
		const region = e.target instanceof Element ? e.target.closest(".doc-comment-span, .cm-table-widget") : null;
		if (!region) return;
		// Ignore moves that stay within the same highlight element (avoids flicker).
		const to = e.relatedTarget;
		if (to instanceof Node && region.contains(to)) return;
		this.setActive(null);
	};
}

export const marginPlugin = ViewPlugin.fromClass(MarginView);
