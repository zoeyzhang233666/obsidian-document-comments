import { isImeComposing } from "../util/dom";
import type { AutosaveDraft } from "../comment-autosave";

/** Capture committed input only. A blur during composition waits for
 *  compositionend, including Chromium's final input in the same turn. */
export const bindAutosave = (
	textarea: HTMLTextAreaElement,
	draft: AutosaveDraft,
	beforeInput?: () => void,
): (() => boolean) => {
	let composing = false;
	let blurred = false;
	const update = () => {
		beforeInput?.();
		draft.update(textarea.value);
		if (blurred) void draft.flush();
	};
	textarea.addEventListener("compositionstart", () => (composing = true));
	textarea.addEventListener("compositionend", () => {
		composing = false;
		queueMicrotask(() => {
			if (!composing) update();
		});
	});
	textarea.addEventListener("input", (event: InputEvent) => {
		if (!composing && !event.isComposing) update();
	});
	textarea.addEventListener("focus", () => (blurred = false));
	textarea.addEventListener("blur", (event) => {
		const cancel = textarea.closest(".dc-field")?.querySelector(".dc-round--cancel");
		if (cancel && cancel === event.relatedTarget) return;
		blurred = true;
		if (!composing) void draft.flush();
	});
	return () => composing;
};

export const composerEnter = (event: KeyboardEvent, composing = false): boolean =>
	event.key === "Enter" && !event.shiftKey && !composing && !isImeComposing(event);
