import { setIcon } from "obsidian";
import { isImeComposing } from "../util/dom";
import type { AutosaveDraft } from "../comment-autosave";
import { bindAutosave, composerEnter } from "./autosave-field";
import {
	draftPlaceholder,
	DraftSubmitHandler,
	EmptySubmitAction,
	emptySubmitLabel,
	submitDraft,
} from "./draft-behavior";

export type DraftComposerHandlers = {
	/** Called with the trimmed text on Enter or the confirm button. */
	onSubmit: DraftSubmitHandler;
	onCancel: () => void;
	/** What an empty confirmation does. The caller applies the action. */
	emptyAction?: EmptySubmitAction;
	autosave?: AutosaveDraft;
	onSaved?: () => void;
	beforeInput?: () => void;
};

/**
 * The inline "new comment" composer card (textarea + cancel/confirm), shared by
 * the editor and reading-view margins. Enter submits, Shift+Enter inserts a
 * newline, Escape cancels. The caller owns what submit/cancel actually do.
 */
export const buildDraftComposer = (
	handlers: DraftComposerHandlers,
): { el: HTMLElement; textarea: HTMLTextAreaElement; setEmptyAction: (action: EmptySubmitAction) => void } => {
	const el = createDiv("doc-comment-card is-draft");
	const box = el.createDiv("dc-field dc-field--composer");
	const initialEmptyAction = handlers.emptyAction ?? "none";
	let emptyLabel = emptySubmitLabel(initialEmptyAction);
	let saving = false;
	const textarea = box.createEl("textarea", {
		cls: "dc-field__input",
		attr: { placeholder: draftPlaceholder(initialEmptyAction), rows: "2" },
	});
	const actions = box.createDiv("dc-field__actions");
	const composing = handlers.autosave ? bindAutosave(textarea, handlers.autosave, handlers.beforeInput) : () => false;
	const setSaving = (value: boolean): void => {
		saving = value;
		textarea.disabled = value;
		actions.querySelectorAll<HTMLButtonElement>("button").forEach((button) => (button.disabled = value));
	};
	const submit = async (): Promise<void> => {
		if (saving || composing()) return;
		setSaving(true);
		const draft = handlers.autosave;
		let result;
		if (draft && (textarea.value.trim() || draft.hasAttemptedSave)) {
			handlers.beforeInput?.();
			draft.update(textarea.value);
			result = await draft.flush();
			if (result.isOk()) handlers.onSaved?.();
		} else {
			result = await submitDraft(textarea.value, handlers.onSubmit);
		}
		if (result.isErr()) {
			setSaving(false);
			textarea.focus({ preventScroll: true });
		}
	};

	const cancelBtn = actions.createEl("button", {
		cls: "dc-round dc-round--cancel",
		attr: { "aria-label": "Cancel" },
	});
	setIcon(cancelBtn, "x");
	cancelBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		if (composing()) return;
		handlers.autosave?.discardUnsent();
		handlers.onCancel();
	});

	const confirmBtn = actions.createEl("button", {
		cls: "dc-round dc-round--confirm",
		attr: { "aria-label": emptyLabel },
	});
	setIcon(confirmBtn, "check");
	confirmBtn.addEventListener("click", (e) => {
		e.stopPropagation();
		void submit();
	});
	textarea.addEventListener("input", () => {
		confirmBtn.setAttribute("aria-label", textarea.value.trim() ? "Comment" : emptyLabel);
	});

	textarea.addEventListener("keydown", (e) => {
		if (composing() || isImeComposing(e)) return;
		if (e.key === "Escape") {
			e.preventDefault();
			handlers.autosave?.discardUnsent();
			handlers.onCancel();
		} else if (composerEnter(e)) {
			e.preventDefault();
			void submit();
		}
	});
	const setEmptyAction = (action: EmptySubmitAction): void => {
		emptyLabel = emptySubmitLabel(action);
		textarea.setAttribute("placeholder", draftPlaceholder(action));
		confirmBtn.setAttribute("aria-label", textarea.value.trim() ? "Comment" : emptyLabel);
	};
	return { el, textarea, setEmptyAction };
};
