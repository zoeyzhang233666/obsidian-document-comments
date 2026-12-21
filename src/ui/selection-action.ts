type CommentSelection = {
	rect: Pick<DOMRect, "right" | "top" | "bottom">;
	isCurrent: () => boolean;
	open: () => void;
};

/** A pointer shortcut that leaves the text selection and keyboard focus alone. */
export class SelectionAction {
	private readonly button: HTMLButtonElement;
	private selection: CommentSelection | null = null;

	constructor(private readonly doc: Document) {
		this.button = doc.body.createEl("button", {
			cls: "dc-selection-action",
			text: "Add comment",
			attr: { type: "button" },
		});
		this.button.remove();
		// Keyboard users have the Add comment command and can assign a hotkey.
		this.button.tabIndex = -1;
		this.button.addEventListener("mousedown", (event) => event.preventDefault());
		this.button.addEventListener("click", () => {
			const selection = this.selection;
			this.hide();
			if (selection?.isCurrent()) selection.open();
		});
		doc.addEventListener("mousedown", this.dismissOutside, true);
		doc.addEventListener("keydown", this.hide, true);
		doc.addEventListener("beforeinput", this.hide, true);
		doc.addEventListener("scroll", this.hide, true);
		doc.addEventListener("selectionchange", this.checkSelection);
		doc.defaultView?.addEventListener("blur", this.hide);
	}

	show(selection: CommentSelection): void {
		const win = this.doc.defaultView;
		if (!win || !selection.isCurrent()) return;
		this.selection = selection;
		this.doc.body.appendChild(this.button);
		const { rect } = selection;
		const width = this.button.offsetWidth;
		const height = this.button.offsetHeight;
		const left = Math.min(rect.right + 8, win.innerWidth - width - 8);
		const top = rect.top >= height + 12 ? rect.top - height - 6 : rect.bottom + 6;
		this.button.setCssStyles({
			left: `${Math.max(8, left)}px`,
			top: `${Math.max(8, Math.min(top, win.innerHeight - height - 8))}px`,
		});
	}

	hide = (): void => {
		this.selection = null;
		this.button.remove();
	};

	private dismissOutside = (event: MouseEvent): void => {
		if (event.target !== this.button) this.hide();
	};

	private checkSelection = (): void => {
		if (this.selection && !this.selection.isCurrent()) this.hide();
	};

	destroy(): void {
		this.hide();
		this.doc.removeEventListener("mousedown", this.dismissOutside, true);
		this.doc.removeEventListener("keydown", this.hide, true);
		this.doc.removeEventListener("beforeinput", this.hide, true);
		this.doc.removeEventListener("scroll", this.hide, true);
		this.doc.removeEventListener("selectionchange", this.checkSelection);
		this.doc.defaultView?.removeEventListener("blur", this.hide);
	}
}
