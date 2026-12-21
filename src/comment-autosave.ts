import { Modal, Notice, type App, type FileSystemAdapter, type TFile } from "obsidian";
import { Result } from "better-result";
import { errorMessage } from "./editor/commands";
import {
	computeAddComment,
	computeAppendReply,
	computeEditEntry,
	findHighlightAtSelection,
	type Change,
} from "./editor/edits";
import { applyCommentEdit } from "./editor/routing";
import { generateId } from "./format/ids";
import { parseComments } from "./format/parse";
import { sanitizeBodyText } from "./format/serialize";
import type { TextRange, ThreadEntry } from "./format/types";

export const COMMENT_SAVE_DELAY = 500;
const STORAGE_KEY = "document-comments:pending-autosaves";

type EntryTarget = { kind: "entry"; id: string; author: string; timestamp?: string };
type AppendTarget = { kind: "append"; id: string; author: string; timestamp: string };
type NewAnchor = TextRange & { quote: string };
type NewTarget = { kind: "new"; id: string; author: string; timestamp: string; anchor: NewAnchor };
type SaveTarget = EntryTarget | AppendTarget | NewTarget;

type PendingSave = {
	path: string;
	target: SaveTarget;
	text: string;
	expected?: string;
	attempted?: string;
};

/** Each new comment and reply gets its identity before its first write. Every
 *  subsequent write, including recovery after a crash, addresses that identity. */
export const autosaveChanges = (doc: string, save: PendingSave): Result<Change[], string> => {
	const { target, text, expected, attempted } = save;
	const comment = parseComments(doc).find((c) => c.id === target.id);
	if (target.kind === "new" && !comment) {
		if (expected !== undefined) return Result.err("The previously saved comment was removed.");
		if (findHighlightAtSelection(doc, target.anchor.from, target.anchor.to)) {
			return Result.err("An empty comment now exists at this selection. Your draft has been kept.");
		}
		return computeAddComment(doc, target.anchor.from, target.anchor.to, {
			id: target.id,
			author: target.author,
			createdAt: target.timestamp,
			expected: target.anchor.quote,
			text,
			allowEmpty: false,
		});
	}
	if (!comment?.body) return Result.err("The comment is no longer in this note.");

	const author = sanitizeBodyText(target.author);
	const matches = comment.thread.flatMap((entry, index) =>
		entry.author === author && entry.timestamp === target.timestamp ? [index] : [],
	);
	if (target.kind === "append" && matches.length === 0 && expected === undefined) {
		return computeAppendReply(doc, target.id, { author, createdAt: target.timestamp, text });
	}

	// Some old replies lack a timestamp. Use their previously read text to
	// disambiguate, and refuse to write if there is more than one possible entry.
	const knownText = (value: string | undefined) =>
		value !== undefined && (value === text || value === expected || value === attempted);
	const candidates =
		target.kind === "entry" && !target.timestamp
			? matches.filter((index) => knownText(comment.thread[index]?.text))
			: matches;
	const index = candidates.length === 1 ? candidates[0] : undefined;
	if (index === undefined) return Result.err("The original comment or reply could not be identified.");
	const current = comment.thread[index]?.text;
	if (current === text) return Result.ok([]);
	if (!knownText(current)) return Result.err("This entry changed elsewhere. Your draft has been kept.");
	return computeEditEntry(doc, target.id, index, text);
};

export class CommentAutosave {
	private pending = new Map<string, PendingSave>();
	private readonly queues = new Map<TFile, Promise<unknown>>();
	private readonly storageKey: string;
	private lastTimestamp = 0;
	private storageWarning = false;

	constructor(private readonly app: App) {
		const adapter = app.vault.adapter as Partial<Pick<FileSystemAdapter, "getBasePath">>;
		this.storageKey = `${STORAGE_KEY}:${adapter?.getBasePath?.() ?? app.vault.getName()}`;
		try {
			const stored = window.localStorage.getItem(this.storageKey);
			const saved: unknown = stored ? JSON.parse(stored) : null;
			if (saved && typeof saved === "object") {
				this.pending = new Map(Object.entries(saved as Record<string, PendingSave>));
			}
		} catch {
			this.warnStorage();
		}
	}

	async noticeRecoveredDrafts(): Promise<void> {
		const paths = new Set([...this.pending.values()].map((save) => save.path));
		for (const path of paths) {
			const file = this.app.vault.getFileByPath(path);
			if (file) await this.verify(file);
		}
		if (this.pending.size) new Notice("Unsaved comment drafts are available in the recovery command.");
	}

	openRecovery(): void {
		if (!this.pending.size) {
			new Notice("There are no unsaved comment drafts.");
			return;
		}
		const modal = new Modal(this.app);
		modal.setTitle("Recover unsaved comment drafts");
		for (const [key, save] of this.pending) {
			const row = modal.contentEl.createDiv();
			row.createEl("p", { text: save.path });
			const text = row.createEl("textarea", { cls: "dc-modal-input", attr: { rows: "4", readonly: "" } });
			text.value = save.text;
			const retry = row.createEl("button", { text: "Retry save" });
			retry.onclick = async () => {
				if (this.pending.get(key) !== save) {
					new Notice("This draft changed. Reopen the recovery window to see the latest text.");
					return;
				}
				const file = this.app.vault.getFileByPath(save.path);
				if (!file) {
					new Notice("The original note could not be found. You can copy the draft text above.");
					return;
				}
				retry.disabled = true;
				const result = await this.write(file, save);
				retry.disabled = false;
				if (result.isOk()) {
					void this.verify(file);
					row.remove();
				}
			};
		}
		modal.open();
	}

	newComment(file: TFile, author: string, anchor: NewAnchor, existingId?: string, id = generateId()): AutosaveDraft {
		if (existingId) return this.reply(file, existingId, author);
		return this.start(file, { kind: "new", id, author, timestamp: this.timestamp(), anchor });
	}

	reply(file: TFile, id: string, author: string): AutosaveDraft {
		return this.start(file, { kind: "append", id, author, timestamp: this.timestamp() });
	}

	edit(file: TFile, id: string, entry: ThreadEntry): AutosaveDraft {
		return this.start(file, { kind: "entry", id, author: entry.author, timestamp: entry.timestamp }, entry.text);
	}

	private start(file: TFile, target: SaveTarget, original?: string): AutosaveDraft {
		const key = generateId(this.pending.keys());
		return new AutosaveDraft(
			target,
			original,
			(save, onlyIfPending) => this.record(key, { ...save, path: file.path }, onlyIfPending),
			(save) => this.write(file, { ...save, path: file.path }),
			() => {
				if (this.pending.delete(key)) this.persist();
			},
		);
	}

	private timestamp(): string {
		this.lastTimestamp = Math.max(Date.now(), this.lastTimestamp + 1);
		return new Date(this.lastTimestamp).toISOString();
	}

	private record(key: string, save: PendingSave, onlyIfPending = false): void {
		if (onlyIfPending && !this.pending.has(key)) return;
		this.pending.set(key, save);
		this.persist();
	}

	private persist(): void {
		try {
			if (this.pending.size)
				window.localStorage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(this.pending)));
			else window.localStorage.removeItem(this.storageKey);
		} catch {
			this.warnStorage();
		}
	}

	private warnStorage(): void {
		if (this.storageWarning) return;
		this.storageWarning = true;
		new Notice("Could not use local draft storage. Keep Obsidian open until the note saves.");
	}

	async verify(file: TFile): Promise<void> {
		const drafts = [...this.pending].filter(([, save]) => save.path === file.path);
		if (!drafts.length) return;
		try {
			const doc = await this.app.vault.read(file);
			let changed = false;
			for (const [key, save] of drafts) {
				if (this.pending.get(key) !== save) continue;
				const result = autosaveChanges(doc, save);
				if (result.isOk() && result.value.length === 0) changed = this.pending.delete(key) || changed;
			}
			if (changed) this.persist();
		} catch {
			// Keep the recovery copy until the note can be read and verified.
		}
	}

	private write(file: TFile, save: PendingSave): Promise<Result<void, string>> {
		const work = (this.queues.get(file) ?? Promise.resolve()).then(async () => {
			const result = await applyCommentEdit(this.app, file, (doc) => autosaveChanges(doc, save)).catch(
				(error: unknown) => Result.err(errorMessage(error)),
			);
			if (result.isErr()) new Notice(`Couldn't save the comment: ${result.error}`);
			else void this.verify(file);
			return result.isErr() ? Result.err(result.error) : Result.ok(undefined);
		});
		this.queues.set(file, work);
		void work.finally(() => {
			if (this.queues.get(file) === work) this.queues.delete(file);
		});
		return work;
	}
}

type SaveSnapshot = Omit<PendingSave, "path">;

/** A single textarea's debounce and write queue. No DOM reads are needed once
 *  the field disappears, so leaving a pane can finish against the captured file. */
export class AutosaveDraft {
	private timer: number | undefined;
	private saving: Promise<Result<void, string>> | undefined;
	private attempted: string | undefined;
	private text: string;

	constructor(
		private target: SaveTarget,
		private saved: string | undefined,
		private readonly record: (save: SaveSnapshot, onlyIfPending?: boolean) => void,
		private readonly write: (save: SaveSnapshot) => Promise<Result<void, string>>,
		private readonly forget: () => void,
	) {
		this.text = saved ?? "";
	}

	get id(): string {
		return this.target.id;
	}

	get hasAttemptedSave(): boolean {
		return this.attempted !== undefined;
	}

	updateAnchor(anchor: NewAnchor): void {
		if (this.target.kind !== "new" || this.attempted !== undefined) return;
		const current = this.target.anchor;
		if (current.quote !== anchor.quote || (current.from === anchor.from && current.to === anchor.to)) return;
		this.target = { ...this.target, anchor };
		if (this.text) this.record(this.snapshot(this.text));
	}

	update(value: string): void {
		this.text = sanitizeBodyText(value.trim());
		window.clearTimeout(this.timer);
		if (!this.text || (this.text === this.saved && !this.saving)) {
			if (!this.hasAttemptedSave) this.forget();
			else if (this.attempted) this.record(this.snapshot(this.attempted), true);
			return;
		}
		this.record(this.snapshot(this.text));
		this.timer = window.setTimeout(() => void this.flush(), COMMENT_SAVE_DELAY);
	}

	discardUnsent(): void {
		window.clearTimeout(this.timer);
		this.text = this.attempted ?? this.saved ?? "";
		if (this.attempted === undefined) this.forget();
		else this.record(this.snapshot(this.text), true);
	}

	private snapshot(text: string): SaveSnapshot {
		return { target: this.target, text, expected: this.saved, attempted: this.attempted };
	}

	async flush(): Promise<Result<void, string>> {
		window.clearTimeout(this.timer);
		if (this.saving) {
			const completed = await this.saving;
			if (completed.isErr()) return completed;
			return this.flush();
		}
		if (!this.text || this.text === this.saved) return Result.ok(undefined);
		const snapshot = this.snapshot(this.text);
		this.attempted = snapshot.text;
		this.record(this.snapshot(snapshot.text));
		const write = this.write(snapshot).then((result) => {
			if (result.isOk()) this.saved = snapshot.text;
			this.saving = undefined;
			if (this.text && this.text !== snapshot.text && this.text !== this.saved)
				this.record(this.snapshot(this.text));
			return result;
		});
		this.saving = write;
		return write;
	}
}
