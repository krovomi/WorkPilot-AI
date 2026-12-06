/**
 * « Affiner avec l'IA »: the person's model (any provider, `runOneShotLLM`)
 * reads up to 30 of the project's estimated cards and proposes how many
 * hours a person without AI takes at each points level. The answer is read
 * into a checked scale (every level, positive, in order, bounded like the
 * settings) or dropped; the person applies it or not in the settings.
 *
 * What the model reads (GDPR): a card's title, the start of its description,
 * its type and its points, as quoted data (S2). Never who works on it, nor
 * any time measured, logged or declared.
 */
import type { Task } from "../../shared/types";
import { SCALE_POINTS, type TimePair } from "../../shared/types/time-ranges";
import { TIME_SCALE_REFINE_LIMITS, type TimeScaleProposal } from "../../shared/types/time-scale-refine";
import { taskPoints } from "../../shared/utils/sprints";
import { type CompletionFn, jsonObject, LANGUAGE_NAMES, oneLine, SYSTEM_PROMPT } from "../board-ask/board-ask-service";
import { quoteUntrusted, untrustedLine } from "../security/untrusted-text";

/** Bounds of a scale value, as `resolveTimeSettings` reads them. */
const MIN_HOURS = 0.1;
const MAX_HOURS = 2000;

/** HTML tags and runs of blanks out of a description, its start kept. */
function descriptionStart(text: string | undefined): string {
	const plain = (text ?? "")
		.replace(/<[^>]*>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	const max = TIME_SCALE_REFINE_LIMITS.description;
	return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain;
}

function updatedAt(task: Task): number {
	const value = new Date(task.updatedAt).getTime();
	return Number.isFinite(value) ? value : 0;
}

/** The cards the model reads: estimated ones, newest first, at most 30. */
export function sampleCards(tasks: readonly Task[]): Task[] {
	return tasks
		.filter((task) => taskPoints(task) > 0)
		.sort((a, b) => updatedAt(b) - updatedAt(a))
		.slice(0, TIME_SCALE_REFINE_LIMITS.cards);
}

function cardLine(task: Task): string {
	const parts = [`${taskPoints(task)} pts`];
	if (task.metadata?.category) parts.push(`type ${task.metadata.category}`);
	const description = descriptionStart(task.description);
	return `${parts.join(" | ")} | ${untrustedLine(task.title, 160)}${description ? ` — ${description}` : ""}`;
}

export function buildScalePrompt(cards: readonly Task[], current: readonly TimePair[], appLanguage: string): string {
	const language = LANGUAGE_NAMES[appLanguage] ?? "English";
	const levels = SCALE_POINTS.map((points, index) => `${points} pts: ${current[index][0]}–${current[index][1]} h`).join(", ");
	return [
		"You help a software team calibrate how long its work takes a developer WITHOUT any AI assistance.",
		"The team sizes cards in story points. Read its cards below to judge what one point means for this team",
		"(the kind of work, the stack, how big a card of each size is), then give, for each points level,",
		"the hours an experienced developer of the team needs without AI: a realistic low and high (20th and 80th percentile),",
		"counting the work itself, its tests and its fixes, not waiting time.",
		`The team's current scale is: ${levels}. Keep it where the cards agree with it.`,
		quoteUntrusted("The team's cards, one per line (points | type | title — description)", cards.map(cardLine).join("\n")),
		"Answer with JSON only:",
		'{"scale":{"1":[low,high],"2":[low,high],"3":[low,high],"5":[low,high],"8":[low,high],"13":[low,high]},"summary":"…"}',
		'- each value in hours, low below high, larger levels never shorter than smaller ones;',
		`- "summary": two sentences on what the cards show about this team's points, in ${language}.`,
	].join("\n\n");
}

function hours(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(value * 10) / 10))
		: undefined;
}

/**
 * The model's answer as a scale: every level read, low ≤ high, and never
 * shorter than the level below (raised to it). Null when a level is missing
 * or unreadable: half a scale is not a proposal.
 */
export function parseScale(raw: string | null): { scale: TimePair[]; summary: string } | null {
	if (!raw) return null;
	const json = jsonObject(raw);
	const levels = json?.scale;
	if (!levels || typeof levels !== "object" || Array.isArray(levels)) return null;
	const scale: TimePair[] = [];
	for (const points of SCALE_POINTS) {
		const value = (levels as Record<string, unknown>)[String(points)];
		if (!Array.isArray(value) || value.length !== 2) return null;
		const a = hours(value[0]);
		const b = hours(value[1]);
		if (a === undefined || b === undefined) return null;
		const below = scale.at(-1) ?? [0, 0];
		const low = Math.max(Math.min(a, b), below[0]);
		scale.push([low, Math.max(a, b, below[1], low)]);
	}
	return { scale, summary: oneLine(json?.summary, TIME_SCALE_REFINE_LIMITS.summary) };
}

export interface RefineScaleInput {
	tasks: readonly Task[];
	/** The scale in the settings now, hours at each points level. */
	current: readonly TimePair[];
	appLanguage: string;
	complete: CompletionFn;
}

/** The proposed scale, or why there is none. */
export async function refineScale(input: RefineScaleInput): Promise<TimeScaleProposal | "no_cards" | "no_answer"> {
	const cards = sampleCards(input.tasks);
	if (cards.length === 0) return "no_cards";
	let raw: string | null;
	try {
		raw = await input.complete(buildScalePrompt(cards, input.current, input.appLanguage), SYSTEM_PROMPT, "time-scale-refine");
	} catch {
		raw = null;
	}
	const parsed = parseScale(raw);
	return parsed ? { ...parsed, cards: cards.length } : "no_answer";
}
