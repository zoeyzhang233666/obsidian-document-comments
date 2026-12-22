// @vitest-environment happy-dom
import { beforeAll, expect, test, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { MarkdownView } from "obsidian";
import { draftField, setDraft } from "../src/editor/draft";
import { marginPlugin } from "../src/editor/margin";
import { ReadingMarginManager, type ReadingDeps } from "../src/reading/margin";
import { installObsidianDom } from "./obsidian-dom";

beforeAll(installObsidianDom);

const prose = "这段是待修改的正文";
const makeEditor = () => {
	const view = new EditorView({
		state: EditorState.create({ doc: prose, extensions: [draftField, marginPlugin] }),
		parent: document.body,
	});
	view.focus();
	view.dispatch({ selection: { anchor: 0, head: prose.length } });
	view.dispatch({ effects: setDraft.of({ id: "draft1", from: 0, to: prose.length, passive: true }) });
	return view;
};

test.each(["", "从剪贴板粘贴的正文"])(
	"keeps focus in the editor so a replacement closes the empty composer (%j)",
	(insert) => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		// Happy DOM sends selectionchange inside Selection.collapse. Chromium
		// queues it, so it cannot re-enter CodeMirror's ongoing state update.
		const suppressSynchronousSelectionChange = (event: Event) => event.stopImmediatePropagation();
		document.addEventListener("selectionchange", suppressSynchronousSelectionChange, true);
		let view: EditorView | undefined;
		try {
			view = makeEditor();
			expect(view.dom.querySelector(".is-draft textarea")).not.toBeNull();
			vi.advanceTimersByTime(10);
			expect(document.activeElement).toBe(view.contentDOM);
			expect(view.state.selection.main.from).toBe(0);
			expect(view.state.selection.main.to).toBe(prose.length);
			expect(view.contentDOM.querySelector(".dc-draft")).toBeNull();

			view.dispatch(view.state.replaceSelection(insert));
			expect(view.state.doc.toString()).toBe(insert);
			expect(view.dom.querySelector(".is-draft textarea")).toBeNull();
		} finally {
			view?.destroy();
			document.removeEventListener("selectionchange", suppressSynchronousSelectionChange, true);
			vi.useRealTimers();
		}
	},
);

test("focusing the composer keeps the original anchor even if the editor selection later changes", () => {
	const view = makeEditor();
	try {
		const box = view.dom.querySelector<HTMLTextAreaElement>(".is-draft textarea");
		box?.focus();
		expect(box).not.toBeNull();
		expect(document.activeElement).toBe(box);
		view.dispatch({ selection: { anchor: 0 } });
		expect(view.state.field(draftField)).toMatchObject({ from: 0, to: prose.length, passive: false });
		expect(view.dom.querySelector(".is-draft textarea")).toBe(box);
		expect(view.state.doc.toString()).toBe(prose);
	} finally {
		view.destroy();
	}
});

test("a reading composer leaves the browser's selected text intact and closes when that selection clears", () => {
	const view = new MarkdownView();
	document.body.appendChild(view.containerEl);
	const reading = view.containerEl.createDiv("markdown-reading-view");
	const scroller = reading.createDiv("markdown-preview-view");
	const paragraph = scroller.createEl("p", { text: prose });
	const focus = view.containerEl.createEl("button");
	focus.focus();
	const selection = document.getSelection()!;
	const range = document.createRange();
	range.selectNodeContents(paragraph);
	selection.addRange(range);
	const manager = new ReadingMarginManager({
		getAuthor: () => "作者",
		highlightColorForAuthor: () => null,
		showComments: () => true,
		showHighlights: () => true,
	} as ReadingDeps);
	try {
		manager.startDraft(view, 0, prose.length, range, prose, "none", undefined, true);
		expect(reading.querySelector(".is-draft textarea")).not.toBeNull();
		expect(document.activeElement).toBe(focus);
		expect(selection.toString()).toBe(prose);
		expect(paragraph.childNodes.length).toBe(1);

		selection.removeAllRanges();
		document.dispatchEvent(new Event("selectionchange"));
		expect(reading.querySelector(".is-draft textarea")).toBeNull();
	} finally {
		manager.destroy();
		view.containerEl.remove();
	}
});
