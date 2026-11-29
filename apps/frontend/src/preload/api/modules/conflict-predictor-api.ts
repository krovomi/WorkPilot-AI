/**
 * Conflict Predictor API
 *
 * Provides API interface for Conflict Predictor functionality
 */

import type {
	ConflictPredictionEvent,
	ConflictPredictionResult,
} from "../../../renderer/stores/conflict-predictor-store";
import { createIpcListener, invokeIpc } from "./ipc-utils";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

export interface ConflictPredictorAPI {
	runConflictPrediction: (projectId: string) => Promise<void>;
	onConflictPredictionError: (callback: (error: string) => void) => () => void;
	onConflictPredictionComplete: (
		callback: (result: ConflictPredictionResult) => void,
	) => () => void;
	onConflictPredictionEvent: (
		callback: (event: ConflictPredictionEvent) => void,
	) => () => void;
}

export const createConflictPredictorAPI = (): ConflictPredictorAPI => ({
	runConflictPrediction: (projectId: string) =>
		invokeIpc(IPC_CHANNELS.RUN_CONFLICT_PREDICTION, { projectId }),

	onConflictPredictionError: (callback: (error: string) => void) => {
		return createIpcListener(IPC_CHANNELS.CONFLICT_PREDICTOR_ERROR, (error: string) => {
			callback(error);
		});
	},

	onConflictPredictionComplete: (callback: (result: ConflictPredictionResult) => void) => {
		return createIpcListener(IPC_CHANNELS.CONFLICT_PREDICTOR_COMPLETE, (result: ConflictPredictionResult) => {
			callback(result);
		});
	},

	onConflictPredictionEvent: (callback: (event: ConflictPredictionEvent) => void) => {
		return createIpcListener(IPC_CHANNELS.CONFLICT_PREDICTOR_EVENT, (event: ConflictPredictionEvent) => {
			callback(event);
		});
	},
});
