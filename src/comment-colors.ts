import { DEFAULT_HIGHLIGHT_COLOR, type HexColor, type ResolvedAuthorColor } from "./author-colors";
import { isCodeComment, resolveCodeAnchor } from "./format/code-anchor";
import { anchorRange } from "./format/parse";
import type { ParsedComment } from "./format/types";

export const COMMENT_COLOR_PALETTE = [
	DEFAULT_HIGHLIGHT_COLOR,
	"#ff62a8", // pink
	"#32b6fa", // blue
	"#65d95c", // green
	"#a981ff", // violet
	"#ff8a42", // orange
] as const satisfies readonly HexColor[];

export type HighlightColorResolver = (author: string, cycleColor?: HexColor) => ResolvedAuthorColor;

/** Parsed notes in Reading view are reused across rendered sections. */
const cachedColors = new WeakMap<readonly ParsedComment[], ReadonlyMap<string, HexColor>>();

/** Count each nonempty text anchor once, before filtering the cards by status or viewport. */
export const cycleColorsFor = (doc: string, comments: readonly ParsedComment[]): ReadonlyMap<string, HexColor> => {
	const cached = cachedColors.get(comments);
	if (cached) return cached;
	const anchors = comments.flatMap((comment) => {
		const range = isCodeComment(comment) ? resolveCodeAnchor(doc, comment) : anchorRange(comment);
		return range && range.to > range.from ? [{ id: comment.id, from: range.from }] : [];
	});
	anchors.sort((a, b) => a.from - b.from);
	const colors = new Map(
		anchors.map(({ id }, index) => [
			id,
			COMMENT_COLOR_PALETTE[index % COMMENT_COLOR_PALETTE.length] ?? DEFAULT_HIGHLIGHT_COLOR,
		]),
	);
	cachedColors.set(comments, colors);
	return colors;
};
