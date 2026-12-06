/**
 * « Affiner avec l'IA » of Settings › Temps estimés: the person's model,
 * whichever provider it is, reads a sample of the project's estimated cards
 * and proposes the team's points-to-hours scale for a person without AI.
 * Nothing is saved until the person applies it in the settings.
 *
 * What the model reads (GDPR): a card's title, the start of its description,
 * its type and its points. Never who works on it, nor any time logged.
 * Design: docs/architecture/task-time-ranges.md (lot 4).
 */
import type { TimePair } from "./time-ranges";

export const TIME_SCALE_REFINE_LIMITS = {
	/** Cards read at most, newest first. */
	cards: 30,
	/** Characters of a description sent. */
	description: 240,
	/** Characters of the model's summary kept. */
	summary: 400,
} as const;

export interface TimeScaleProposal {
	/** Hours, low / high, at each of `SCALE_POINTS` (1, 2, 3, 5, 8, 13). */
	scale: TimePair[];
	/** Two sentences on what the model saw, in the app's language. */
	summary: string;
	/** Cards the model read. */
	cards: number;
}

/** Why no proposal came back: no estimated card to read, or no usable answer. */
export type TimeScaleRefineError = "no_cards" | "no_answer" | "server_unreachable" | "unknown_project";
