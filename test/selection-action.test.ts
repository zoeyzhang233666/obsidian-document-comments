// @vitest-environment happy-dom
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { SelectionAction } from "../src/ui/selection-action";
import { installObsidianDom } from "./obsidian-dom";

beforeAll(installObsidianDom);
afterEach(() => document.body.replaceChildren());

test("showing the shortcut retains the selected text and keeps editing events available", () => {
	const editor = document.body.appendChild(document.createElement("textarea"));
	editor.value = "这段可以删掉或替换";
	const action = new SelectionAction(document);
	const open = vi.fn();
	try {
		editor.focus();
		editor.select();
		const keyboard = vi.fn();
		editor.addEventListener("keydown", keyboard);
		const show = () => action.show({ rect: new DOMRect(30, 60, 0, 18), isCurrent: () => true, open });

		for (const event of [
			new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
			new KeyboardEvent("keydown", { key: "v", metaKey: true, bubbles: true, cancelable: true }),
			new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }),
		]) {
			show();
			expect(document.activeElement).toBe(editor);
			expect(editor.selectionStart).toBe(0);
			expect(editor.selectionEnd).toBe(editor.value.length);
			expect(document.querySelector(".dc-selection-action")).not.toBeNull();
			expect(editor.dispatchEvent(event)).toBe(true);
			expect(keyboard).toHaveBeenLastCalledWith(event);
			expect(document.querySelector(".dc-selection-action")).toBeNull();
		}
		expect(open).not.toHaveBeenCalled();
	} finally {
		action.destroy();
	}
});

test("clicking the shortcut preserves the selection until it explicitly opens the composer", () => {
	const action = new SelectionAction(document);
	const open = vi.fn();
	let current = true;
	const show = () => action.show({ rect: new DOMRect(30, 60, 0, 18), isCurrent: () => current, open });
	try {
		show();
		const button = document.querySelector<HTMLButtonElement>(".dc-selection-action");
		expect(button).not.toBeNull();
		expect(button?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
		expect(open).not.toHaveBeenCalled();
		button?.click();
		expect(open).toHaveBeenCalledOnce();
		expect(document.querySelector(".dc-selection-action")).toBeNull();

		show();
		current = false;
		document.dispatchEvent(new Event("selectionchange"));
		expect(document.querySelector(".dc-selection-action")).toBeNull();
		button?.click();
		expect(open).toHaveBeenCalledOnce();
	} finally {
		action.destroy();
	}
});
