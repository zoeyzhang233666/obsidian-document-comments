import {
	App,
	PluginSettingTab,
	Setting,
	type SettingControl,
	type SettingDefinition,
	type SettingDefinitionItem,
} from "obsidian";
import type DocCommentsPlugin from "./main";
import type { AuthorColorAssignments } from "./author-colors";

const OPEN_SIDEBAR_CHOICES = {
	never: "Never",
	withComments: "For notes with comments",
	always: "For every note",
} as const;

export type OpenSidebarMode = keyof typeof OPEN_SIDEBAR_CHOICES;

const HIGHLIGHT_MODE_CHOICES = {
	cycle: "Cycle by comment",
	yellow: "Original yellow",
	author: "By author",
} as const;

type HighlightMode = keyof typeof HIGHLIGHT_MODE_CHOICES;

export type DocCommentsSettings = {
	/** Author handle attached to comments you create. Empty falls back to "me". */
	author: string;
	/** Master toggle for the margin column. */
	showComments: boolean;
	/** Show resolved comments in the margin. */
	showResolved: boolean;
	/** Show the in-text highlights. Independent of the comment column, so the
	 *  underlines can stay while the cards are hidden. */
	showHighlights: boolean;
	showHighlightUnderlines: boolean;
	/** Show the selection shortcut. Keep the saved key from the earlier composer setting. */
	autoOpenComposer: boolean;
	/** Move the text left so the [text + column] block is centered as a unit. Off
	 *  keeps the text where Obsidian centers it and moves it only as far as the
	 *  column needs. Off adds `dc-centered` next to `dc-has` (see editor/layout.ts
	 *  and reading/margin.ts). */
	shiftTextForComments: boolean;
	/** Open the comments sidebar when a note opens. */
	openSidebar: OpenSidebarMode;
	/** Show tall margin cards whole instead of as a "Show more" preview. */
	expandCards: boolean;
	/** Allow a blank comment to persist with an empty comment card. */
	allowEmptyComments: boolean;
	/** Apply stored per-author colors to highlights and author names. */
	authorColorsEnabled: boolean;
	/** Cycle by document order when author colors are off. */
	cycleHighlightColors: boolean;
	/** Local, persistent colors keyed by the canonical original highlight creator. */
	authorColors: AuthorColorAssignments;
	/** Authors whose generated mapping was explicitly deleted. */
	excludedAuthorColors: string[];
};

export const DEFAULT_SETTINGS: DocCommentsSettings = {
	author: "",
	showComments: true,
	showResolved: false,
	showHighlights: true,
	showHighlightUnderlines: false,
	autoOpenComposer: true,
	shiftTextForComments: true,
	openSidebar: "never",
	expandCards: false,
	allowEmptyComments: false,
	authorColorsEnabled: false,
	cycleHighlightColors: true,
	authorColors: {},
	excludedAuthorColors: [],
};

type DocCommentsSettingKey = Exclude<keyof DocCommentsSettings, "authorColors" | "excludedAuthorColors">;
type ControlKey = Exclude<DocCommentsSettingKey, "cycleHighlightColors"> | "highlightMode";

type TextControl = { type: "text"; placeholder: string };
type ToggleControl = { type: "toggle" };
type DropdownControl = { type: "dropdown"; options: Record<string, string> };

/** Single source of truth for each setting's copy and control. Both the
 *  declarative `getSettingDefinitions()` API (newer Obsidian) and the imperative
 *  `display()` fallback (older Obsidian) render from this, so their labels and
 *  defaults can't drift apart. */
const SETTING_META: ReadonlyArray<{
	key: ControlKey;
	name: string;
	desc: string;
	aliases: string[];
	control: TextControl | ToggleControl | DropdownControl;
}> = [
	{
		key: "author",
		name: "Author",
		desc: 'Name attached to comments you create. Defaults to "me".',
		aliases: ["comment author", "display name"],
		control: { type: "text", placeholder: "Me" },
	},
	{
		key: "showComments",
		name: "Show comments",
		desc: "Show the comment column. You can also toggle this from the ribbon or the command palette.",
		aliases: ["comment column", "margin comments"],
		control: { type: "toggle" },
	},
	{
		key: "showResolved",
		name: "Show resolved comments",
		desc: "Keep resolved comments visible in the margin.",
		aliases: ["resolved comments"],
		control: { type: "toggle" },
	},
	{
		key: "showHighlights",
		name: "Show highlights",
		desc: "Show the highlighted text. Stays on when the comment column is hidden.",
		aliases: ["text highlights", "underlines"],
		control: { type: "toggle" },
	},
	{
		key: "showHighlightUnderlines",
		name: "Underline highlighted text",
		desc: "Add the original underline to comment highlights.",
		aliases: ["highlight underline"],
		control: { type: "toggle" },
	},
	{
		key: "autoOpenComposer",
		name: "Show comment button on selection",
		desc: "Show an Add comment button after selecting note text on desktop. Click it to start a comment.",
		aliases: ["select to comment"],
		control: { type: "toggle" },
	},
	{
		key: "shiftTextForComments",
		name: "Shift text to make room for comments",
		desc: "Move the note left so the comment column fits beside it. When off, the note stays centered and moves only if the column doesn't fit.",
		aliases: ["center text", "text position", "comment column layout"],
		control: { type: "toggle" },
	},
	{
		key: "openSidebar",
		name: "Open comments sidebar automatically",
		desc: "Open the comments sidebar when you open a note. Desktop only.",
		aliases: ["default view", "comments panel", "auto open"],
		control: { type: "dropdown", options: OPEN_SIDEBAR_CHOICES },
	},
	{
		key: "expandCards",
		name: "Show comment cards expanded",
		desc: "Show the whole thread on each card in the margin, without Show more. A thread too tall for the pane keeps its preview and link to the sidebar.",
		aliases: ["show more", "long comments", "collapse cards", "clamp"],
		control: { type: "toggle" },
	},
	{
		key: "allowEmptyComments",
		name: "Allow empty comments",
		desc: "Allow new comments without text. Existing empty comments remain available when this setting is off.",
		aliases: ["empty comments", "comment-free highlights"],
		control: { type: "toggle" },
	},
	{
		key: "highlightMode",
		name: "Highlight color mode",
		desc: "Cycle through six colors in document order, use the original yellow, or color by author.",
		aliases: ["alternate colors", "people colors", "highlight color mode"],
		control: { type: "dropdown", options: HIGHLIGHT_MODE_CHOICES },
	},
];

const highlightMode = (settings: DocCommentsSettings): HighlightMode =>
	settings.authorColorsEnabled ? "author" : settings.cycleHighlightColors ? "cycle" : "yellow";

const controlFor = ({ key, control }: (typeof SETTING_META)[number]): SettingControl<string> => {
	if (key === "highlightMode") {
		return {
			type: "dropdown",
			key,
			defaultValue: highlightMode(DEFAULT_SETTINGS),
			options: HIGHLIGHT_MODE_CHOICES,
		};
	}
	if (control.type === "text") {
		return { type: "text", key, defaultValue: DEFAULT_SETTINGS[key] as string, placeholder: control.placeholder };
	}
	if (control.type === "dropdown") {
		return { type: "dropdown", key, defaultValue: DEFAULT_SETTINGS[key] as string, options: control.options };
	}
	return { type: "toggle", key, defaultValue: DEFAULT_SETTINGS[key] as boolean };
};

export class DocCommentsSettingTab extends PluginSettingTab {
	constructor(
		app: App,
		private plugin: DocCommentsPlugin,
	) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem<string>[] {
		const base: SettingDefinitionItem<string>[] = SETTING_META.map((meta) => ({
			name: meta.name,
			desc: meta.desc,
			aliases: meta.aliases,
			control: controlFor(meta),
		}));
		const settingsError = this.plugin.settingsError();
		if (settingsError) base.push(this.settingsErrorDefinition(settingsError));
		if (!this.plugin.settings.authorColorsEnabled) return base;
		return [...base, this.authorColorGroup()];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		await this.applySetting(key as ControlKey, value);
	}

	getControlValue(key: string): unknown {
		if (key === "highlightMode") return highlightMode(this.plugin.settings);
		return this.plugin.settings[key as DocCommentsSettingKey];
	}

	display(): void {
		this.renderLegacy();
	}

	private renderLegacy(): void {
		const { containerEl } = this;
		containerEl.replaceChildren();
		for (const meta of SETTING_META) {
			const setting = new Setting(containerEl).setName(meta.name).setDesc(meta.desc);
			if (meta.control.type === "text") {
				const placeholder = meta.control.placeholder;
				setting.addText((text) =>
					text
						.setPlaceholder(placeholder)
						.setValue(String(this.getControlValue(meta.key)))
						.onChange((value) => void this.applySetting(meta.key, value)),
				);
			} else if (meta.control.type === "dropdown") {
				const options = meta.control.options;
				setting.addDropdown((dropdown) =>
					dropdown
						.addOptions(options)
						.setValue(String(this.getControlValue(meta.key)))
						.onChange((value) => void this.applySetting(meta.key, value)),
				);
			} else {
				setting.addToggle((toggle) =>
					toggle
						.setValue(Boolean(this.getControlValue(meta.key)))
						.onChange((value) => void this.applySetting(meta.key, value)),
				);
			}
		}
		const settingsError = this.plugin.settingsError();
		if (settingsError) new Setting(containerEl).setName("Settings error").setDesc(settingsError);
		if (!this.plugin.settings.authorColorsEnabled) return;

		new Setting(containerEl).setName("Highlight colors").setHeading();
		this.configureIndexStatus(new Setting(containerEl));
		const { active, missing, uncolored } = this.plugin.authorColorView();
		active.forEach((author) => this.configureAuthorColorRow(new Setting(containerEl), author, false));
		if (missing.length > 0) {
			new Setting(containerEl).setName("Not currently found").setHeading();
			missing.forEach((author) => this.configureAuthorColorRow(new Setting(containerEl), author, true));
		}
		if (uncolored.length === 0) return;
		new Setting(containerEl).setName("Uncolored").setHeading();
		uncolored.forEach((author) => this.configureUncoloredAuthorRow(new Setting(containerEl), author));
	}

	refresh(): void {
		const dynamicTab = this as unknown as { update?: () => void };
		if (dynamicTab.update) {
			dynamicTab.update();
			return;
		}
		this.renderLegacy();
	}

	private authorColorGroup(): SettingDefinitionItem<string> {
		const { active, missing, uncolored } = this.plugin.authorColorView();
		const authorRow = (author: string, unavailable: boolean): SettingDefinition<string> => ({
			name: author,
			desc: unavailable ? "This creator is not currently found in the vault." : undefined,
			render: (setting) => this.configureAuthorColorRow(setting, author, unavailable),
		});
		const uncoloredRow = (author: string): SettingDefinition<string> => ({
			name: author,
			desc: "No color assigned. Uses the normal theme text color.",
			render: (setting) => this.configureUncoloredAuthorRow(setting, author),
		});
		const missingHeading: SettingDefinition<string>[] =
			missing.length === 0
				? []
				: [
						{
							name: "Not currently found",
							searchable: false,
							render: (setting) => {
								setting.setName("Not currently found").setHeading();
							},
						},
					];
		const uncoloredHeading: SettingDefinition<string>[] =
			uncolored.length === 0
				? []
				: [
						{
							name: "Uncolored",
							searchable: false,
							render: (setting) => {
								setting.setName("Uncolored").setHeading();
							},
						},
					];
		return {
			type: "group",
			heading: "Highlight colors",
			items: [
				{
					name: "Highlight color index",
					searchable: false,
					render: (setting) => this.configureIndexStatus(setting),
				},
				...active.map((author) => authorRow(author, false)),
				...missingHeading,
				...missing.map((author) => authorRow(author, true)),
				...uncoloredHeading,
				...uncolored.map(uncoloredRow),
			],
		};
	}

	private configureIndexStatus(setting: Setting): void {
		const { state, saveError } = this.plugin.authorColorView();
		const description =
			state.status === "idle"
				? "Waiting to scan Markdown files for highlight creators."
				: state.status === "scanning"
					? "Scanning Markdown files for highlight creators…"
					: state.status === "partial"
						? `Found creators, but ${state.errors.length} file${state.errors.length === 1 ? "" : "s"} could not be read.`
						: "Colors are stored locally in this plugin's data.json file.";
		setting.setName("Creators").setDesc(saveError ? `${description} ${saveError}` : description);
		setting.addButton((button) =>
			button
				.setButtonText("Rescan")
				.setDisabled(state.status === "scanning")
				.onClick(() => void this.plugin.rescanAuthors()),
		);
	}

	private configureAuthorColorRow(setting: Setting, author: string, unavailable: boolean): void {
		const assignment = this.plugin.settings.authorColors[author];
		if (!assignment) return;
		setting.settingEl.classList.add("dc-author-color-setting");
		const row = setting.setName(author);
		if (unavailable) row.setDesc("This creator is not currently found in the vault.");
		row.addColorPicker((picker) =>
			picker.setValue(assignment.color).onChange((value) => void this.plugin.setAuthorColor(author, value)),
		);
		row.addExtraButton((button) =>
			button
				.setIcon("trash-2")
				.setTooltip("Delete this color assignment")
				.onClick(() => void this.plugin.deleteAuthorColor(author)),
		);
	}

	private configureUncoloredAuthorRow(setting: Setting, author: string): void {
		setting.settingEl.classList.add("dc-author-color-setting");
		setting
			.setName(author)
			.setDesc("No color assigned. Uses the normal theme text color.")
			.addButton((button) =>
				button.setButtonText("Assign color").onClick(() => void this.plugin.restoreAuthorColor(author)),
			);
	}

	private settingsErrorDefinition(message: string): SettingDefinition<string> {
		return {
			name: "Settings error",
			desc: message,
			searchable: false,
			render: (setting) => {
				setting.setName("Settings error").setDesc(message);
			},
		};
	}

	private assignSetting(key: ControlKey, value: unknown): void {
		if (key === "author") this.plugin.settings.author = String(value);
		else if (key === "showComments") this.plugin.settings.showComments = Boolean(value);
		else if (key === "showResolved") this.plugin.settings.showResolved = Boolean(value);
		else if (key === "showHighlights") this.plugin.settings.showHighlights = Boolean(value);
		else if (key === "showHighlightUnderlines") this.plugin.settings.showHighlightUnderlines = Boolean(value);
		else if (key === "autoOpenComposer") this.plugin.settings.autoOpenComposer = Boolean(value);
		else if (key === "shiftTextForComments") this.plugin.settings.shiftTextForComments = Boolean(value);
		else if (key === "openSidebar") this.plugin.settings.openSidebar = value as OpenSidebarMode;
		else if (key === "expandCards") this.plugin.settings.expandCards = Boolean(value);
		else if (key === "allowEmptyComments") this.plugin.settings.allowEmptyComments = Boolean(value);
		else if (key === "authorColorsEnabled") this.plugin.settings.authorColorsEnabled = Boolean(value);
	}

	/** Persist one setting and run its side effects (editor refresh, ribbon sync).
	 *  Shared by both the declarative and imperative settings paths. */
	private async applySetting(key: ControlKey, value: unknown): Promise<void> {
		const previous = this.getControlValue(key);
		const { authorColorsEnabled, cycleHighlightColors } = this.plugin.settings;
		if (key === "highlightMode") {
			if (value !== "cycle" && value !== "yellow" && value !== "author") return;
			this.plugin.settings.authorColorsEnabled = value === "author";
			this.plugin.settings.cycleHighlightColors = value === "cycle";
		} else this.assignSetting(key, value);
		const saved = await this.plugin.saveSettings();
		if (saved.isErr()) {
			if (key === "highlightMode") {
				this.plugin.settings.authorColorsEnabled = authorColorsEnabled;
				this.plugin.settings.cycleHighlightColors = cycleHighlightColors;
			} else this.assignSetting(key, previous);
			this.refresh();
			return;
		}
		// Debounced: onChange fires per keystroke, and assigning eagerly persisted a
		// generated color for every prefix of the name ("A", "Al", "Ali", …).
		if (key === "author") this.plugin.scheduleCurrentAuthorColor();
		this.plugin.refreshEditors();
		if (key === "showComments") this.plugin.updateRibbon();
		if (!authorColorsEnabled && this.plugin.settings.authorColorsEnabled) {
			await this.plugin.scanAuthorsIfEnabled();
		}
		this.refresh();
	}
}
