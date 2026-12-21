// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { TFile, type App } from "obsidian";
import { Result } from "better-result";
import { CommentAutosave, COMMENT_SAVE_DELAY } from "../src/comment-autosave";
import { parseComments } from "../src/format/parse";
import { Card } from "../src/ui/card";
import { buildDraftComposer } from "../src/ui/draft-composer";
import { installObsidianDom } from "./obsidian-dom";

beforeAll(installObsidianDom);
afterEach(() => {
	vi.useRealTimers();
	window.localStorage.clear();
	document.body.replaceChildren();
});

const novel = "大雨停了，檐角的水珠还在往下落。";
const phrase = "檐角的水珠";
const anchor = { from: novel.indexOf(phrase), to: novel.indexOf(phrase) + phrase.length, quote: phrase };

const vault = () => {
	const first = new TFile("第一章.md");
	const second = new TFile("第二章.md");
	const files = new Map([
		[first, novel],
		[second, "这一章没有批注。"],
	]);
	let offline = false;
	const app = {
		vault: {
			getName: () => "测试库",
			process: async (file: TFile, edit: (doc: string) => string) => {
				if (offline) throw new Error("磁盘不可写");
				const data = edit(files.get(file) ?? "");
				files.set(file, data);
				return data;
			},
			read: async (file: TFile) => files.get(file),
		},
		workspace: { getLeavesOfType: () => [] },
	} as unknown as App;
	return {
		first,
		second,
		files,
		app,
		backup: () => {
			const value = window.localStorage.getItem("document-comments:pending-autosaves:测试库");
			return value ? JSON.parse(value) : undefined;
		},
		offline: (value: boolean) => (offline = value),
	};
};

const input = (field: HTMLTextAreaElement, value: string, composing = false) => {
	field.value = value;
	field.dispatchEvent(new InputEvent("input", { isComposing: composing, bubbles: true }));
};

test("committing Chinese IME text only saves the selected characters and keeps the composer and caret", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const fixture = vault();
	const store = new CommentAutosave(fixture.app);
	const autosave = store.newComment(fixture.first, "作者", anchor);
	const manual = vi.fn(() => Result.ok(undefined));
	const close = vi.fn();
	const { el, textarea } = buildDraftComposer({ autosave, onSubmit: manual, onCancel: close });
	document.body.append(el);
	textarea.focus();
	textarea.dispatchEvent(new CompositionEvent("compositionstart"));
	input(textarea, "qingjie", true);
	// Some native keyboards report composition through compositionstart even
	// when their candidate keydown does not set KeyboardEvent.isComposing.
	const candidate = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
	textarea.dispatchEvent(candidate);
	await vi.advanceTimersByTimeAsync(COMMENT_SAVE_DELAY * 2);
	expect(candidate.defaultPrevented).toBe(false);
	expect(fixture.files.get(fixture.first)).toBe(novel);

	textarea.value = "情节转折可以晚两句揭开。";
	textarea.dispatchEvent(new CompositionEvent("compositionend"));
	textarea.setSelectionRange(2, 2);
	await Promise.resolve();
	await vi.advanceTimersByTimeAsync(COMMENT_SAVE_DELAY);
	expect(parseComments(fixture.files.get(fixture.first) ?? "")[0]?.thread[0]?.text).toBe(textarea.value);
	expect(document.activeElement).toBe(textarea);
	expect(textarea.selectionStart).toBe(2);
	expect(close).not.toHaveBeenCalled();
	expect(manual).not.toHaveBeenCalled();

	input(textarea, "情节转折可以晚两句揭开。\n" + "先用环境暗示人物的迟疑。".repeat(50));
	textarea.blur(); // flush before the debounce when leaving a pane
	await autosave.flush();
	const comments = parseComments(fixture.files.get(fixture.first) ?? "");
	expect(comments.map((c) => c.id)).toEqual([autosave.id]);
	expect(comments[0]?.thread.map((entry) => entry.text)).toEqual([textarea.value]);
	expect(fixture.files.get(fixture.second)).toBe("这一章没有批注。");
});

test("switching files during a reply retains the previous note and edits that same reply", async () => {
	const fixture = vault();
	const store = new CommentAutosave(fixture.app);
	const start = store.newComment(fixture.first, "主笔", anchor);
	start.update("原批注");
	await start.flush();
	const reply = store.reply(fixture.first, start.id, "审稿人");
	reply.update("第一段回应");
	const writing = reply.flush();
	reply.update("第一段回应。补一道伏笔。");
	const leaving = reply.flush();
	await Promise.all([writing, leaving]);

	const [thread] = parseComments(fixture.files.get(fixture.first) ?? "");
	expect(thread?.thread.map((e) => e.text)).toEqual(["原批注", "第一段回应。补一道伏笔。"]);
	expect(fixture.files.get(fixture.second)).toBe("这一章没有批注。");
	const entry = thread?.thread[1];
	if (!entry) throw new Error("missing reply");
	const edit = store.edit(fixture.first, start.id, entry);
	edit.update("改写成更自然的铺垫。");
	await edit.flush();
	expect(parseComments(fixture.files.get(fixture.first) ?? "")[0]?.thread.map((e) => e.text)).toEqual([
		"原批注",
		"改写成更自然的铺垫。",
	]);
});

test("keeps the recoverable draft on write failure and refuses to overwrite an externally changed entry", async () => {
	const fixture = vault();
	const store = new CommentAutosave(fixture.app);
	const start = store.newComment(fixture.first, "主笔", anchor);
	fixture.offline(true);
	start.update("未落盘的分析");
	expect((await start.flush()).isErr()).toBe(true);
	expect(fixture.backup()).toEqual(
		expect.objectContaining({
			[Object.keys(fixture.backup() as object)[0]!]: expect.objectContaining({
				text: "未落盘的分析",
				path: fixture.first.path,
			}),
		}),
	);

	fixture.offline(false);
	expect((await start.flush()).isOk()).toBe(true);
	const doc = fixture.files.get(fixture.first) ?? "";
	const entry = parseComments(doc)[0]?.thread[0];
	if (!entry) throw new Error("missing entry");
	const edit = store.edit(fixture.first, start.id, entry);
	edit.update("本地修改");
	fixture.files.set(fixture.first, doc.replace("未落盘的分析", "另一处的修改"));
	expect((await edit.flush()).isErr()).toBe(true);
	expect(fixture.files.get(fixture.first)).toContain("另一处的修改");
	expect(fixture.files.get(fixture.first)).not.toContain("本地修改");
});

test("whitespace in a composer never creates an empty comment through autosave", async () => {
	const fixture = vault();
	const store = new CommentAutosave(fixture.app);
	const draft = store.newComment(fixture.first, "作者", anchor);
	draft.update(" \n ");
	await draft.flush();
	expect(fixture.files.get(fixture.first)).toBe(novel);
	expect(fixture.backup()).toBeUndefined();
});

test("the reply composer stays mounted when its own saved thread update arrives", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const fixture = vault();
	const store = new CommentAutosave(fixture.app);
	const start = store.newComment(fixture.first, "作者", anchor);
	start.update("原批注");
	await start.flush();
	const currentThread = () => parseComments(fixture.files.get(fixture.first) ?? "")[0]!;
	const manual = vi.fn(() => Result.ok(undefined));
	const noOp = () => {};
	const card = new Card(
		currentThread(),
		{
			getAuthor: () => "作者",
			reply: manual,
			editEntry: noOp,
			deleteEntry: noOp,
			onResize: noOp,
			onHover: noOp,
			onClickAnchor: noOp,
			setResolved: noOp,
			remove: noOp,
			toggleReaction: noOp,
		},
		{ sourcePath: () => fixture.first.path, autosave: { store, file: fixture.first } },
	);
	document.body.append(card.el);
	card.el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
	const field = card.el.querySelector("textarea")!;
	field.focus();
	input(field, "第一句回复");
	field.setSelectionRange(2, 2);
	await vi.advanceTimersByTimeAsync(COMMENT_SAVE_DELAY);
	card.update(currentThread());
	expect(card.el.querySelector("textarea")).toBe(field);
	expect(document.activeElement).toBe(field);
	expect(field.selectionStart).toBe(2);
	input(field, "第一句回复。再补一句。");
	card.destroy(); // teardown does not depend on a blur from a detached field
	await vi.advanceTimersByTimeAsync(0);
	expect(currentThread().thread.map((entry) => entry.text)).toEqual(["原批注", "第一句回复。再补一句。"]);
	expect(manual).not.toHaveBeenCalled();
});
