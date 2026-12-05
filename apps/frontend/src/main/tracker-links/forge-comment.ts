/**
 * What the forge adapters share: the comment that names a card, made inert for a forge's Markdown (GitHub,
 * GitLab): it reads as written, and nothing in it acts. A word that a forge
 * would turn into a mention (`@name`, GitLab's `@all`), a reference to another
 * issue, merge request, label or milestone (`#7`, `org/app#7`, `!3`, `~bug`,
 * `%v1`, `&2`, `$4`, `GH-7`) or a link (`https://…`, `www.…`) is quoted as
 * code, where no forge reads one. The characters that make emphasis, code,
 * a link or HTML are escaped, and so is a line that would start a heading,
 * list, quote or GitLab quick action (`/close`).
 */

/** A character that makes the word it is in act on a forge. */
const ACTIVE = /[@#!~%&$]|:\/\/|^www\.|^gh-\d/i;
/** What CommonMark and GFM read as markup in running text. */
const MARKUP = /[\\`*_[\]<>|]/g;
/** A line start that makes a block: heading, list, quote, rule, quick action. */
const BLOCK_START = /^[-+>=/]/;
const ORDERED_START = /^(\d+)([.)])/;

/** `word` as a code span: delimited by more backticks than it holds in a row. */
function codeSpan(word: string): string {
	const longest = Math.max(0, ...(word.match(/`+/g) ?? []).map((run) => run.length));
	const fence = "`".repeat(longest + 1);
	const pad = word.startsWith("`") || word.endsWith("`") ? " " : "";
	return `${fence}${pad}${word}${pad}${fence}`;
}

function inertWord(word: string): string {
	return ACTIVE.test(word) ? codeSpan(word) : word.replace(MARKUP, "\\$&");
}

function inertLine(line: string): string {
	const text = line
		.split(/(\s+)/)
		.map((part, index) => (index % 2 === 1 || !part ? part : inertWord(part)))
		.join("");
	if (BLOCK_START.test(text)) return `\\${text}`;
	return text.replace(ORDERED_START, "$1\\$2");
}

/** `text` as Markdown that shows it as written, without mention, reference, link or markup. */
export function inertMarkdown(text: string): string {
	return text.split(/\r?\n/).map(inertLine).join("\n");
}

/** The HTTP status a forge call failed with (`GitHub API error: 404 …`), if it says one. */
export function httpStatusOf(error: unknown): number | undefined {
	const match = error instanceof Error ? /\bAPI error:? (\d{3})\b/.exec(error.message) : null;
	return match ? Number(match[1]) : undefined;
}

/** Whether a failure says the forge has no such thing (any more). */
export const isGone = (error: unknown): boolean => {
	const status = httpStatusOf(error);
	return status === 404 || status === 410;
};

/** A ticket number or comment id a forge path may take: digits only. */
export const isForgeNumber = (value: string): boolean => /^\d{1,20}$/.test(value);

/** The id a forge gave the comment it wrote, else null. */
export function commentIdOf(answer: unknown): string | null {
	const id = (answer as { id?: unknown } | null)?.id;
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) return String(id);
	return typeof id === "string" && isForgeNumber(id) ? id : null;
}

/** An https or http address, else nothing: the card only opens a web page. */
export const webAddress = (value: unknown): string =>
	typeof value === "string" && /^https?:\/\/\S+$/i.test(value) ? value : "";

/** A string the forge gave, else undefined. */
export const textOf = (value: unknown): string | undefined =>
	typeof value === "string" && value ? value : undefined;
