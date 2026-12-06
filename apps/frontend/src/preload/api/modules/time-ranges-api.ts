/**
 * The time ranges' human sources (main/ipc-handlers/time-ranges-handlers.ts):
 * « Affiner avec l'IA » proposes a points-to-hours scale; nothing is saved.
 */

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import type { IPCResult } from "../../../shared/types";
import type { TimePair } from "../../../shared/types/time-ranges";
import type { TimeScaleProposal } from "../../../shared/types/time-scale-refine";
import { invokeIpc } from "./ipc-utils";

export interface TimeRangesAPI {
	/** A scale proposed by the person's model from the project's cards. */
	refineTimeScale: (request: { projectId: string; scale: TimePair[] }) => Promise<IPCResult<TimeScaleProposal>>;
}

export const createTimeRangesAPI = (): TimeRangesAPI => ({
	refineTimeScale: (request) => invokeIpc(IPC_CHANNELS.TIME_RANGES_REFINE_SCALE, request),
});
