/**
 * IPC of the time ranges' human sources (docs/architecture/task-time-ranges.md,
 * lot 4): « Affiner avec l'IA » in Settings › Temps estimés. The renderer
 * names a project and the scale its settings show; both are checked here
 * (S6). The cards are read here, from the project's file or from the server,
 * which only sends what its caller may read. Nothing is written: the person
 * applies the proposal in the settings, which they then save.
 */
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import type { IPCResult, Task } from "../../shared/types";
import { SCALE_POINTS, type TimePair } from "../../shared/types/time-ranges";
import type { TimeScaleProposal, TimeScaleRefineError } from "../../shared/types/time-scale-refine";
import { resolveTimeSettings } from "../../shared/utils/time-ranges";
import { getAppLanguage } from "../app-language";
import type { CompletionFn } from "../board-ask/board-ask-service";
import { runOneShotLLM } from "../oneshot-llm";
import { projectStore } from "../project-store";
import { getRemoteTasks } from "../remote-board";
import { getServerProject } from "../server-projects";
import { refineScale } from "../time-ranges/scale-refine";

const COMPLETION_TIMEOUT_MS = 60_000;
const MAX_PROJECT_ID = 200;

export interface RefineScaleRequest {
	projectId: string;
	/** The scale the settings show now (maybe not saved yet), hours at each points level. */
	scale: TimePair[];
}

/** The request, revalidated (S6); the scale read like saved settings, or the reason it is refused. */
export function parseRefineRequest(raw: unknown): RefineScaleRequest | string {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "Invalid request";
	const { projectId, scale } = raw as Record<string, unknown>;
	if (typeof projectId !== "string" || !projectId || projectId.length > MAX_PROJECT_ID) return "Invalid project id";
	if (!Array.isArray(scale) || scale.length !== SCALE_POINTS.length) return "Invalid scale";
	const manualScale = Object.fromEntries(SCALE_POINTS.map((points, index) => [String(points), scale[index]]));
	return { projectId, scale: resolveTimeSettings({ manualScale }).manualScale };
}

async function boardOf(projectId: string): Promise<{ projectDir: string; tasks: Task[] } | TimeScaleRefineError> {
	const server = getServerProject(projectId);
	if (server) {
		const remote = await getRemoteTasks(server);
		if (!remote.success || !remote.data) return "server_unreachable";
		return { projectDir: server.path, tasks: remote.data };
	}
	const project = projectStore.getProject(projectId);
	if (!project) return "unknown_project";
	return { projectDir: project.path, tasks: projectStore.getTasks(project.id) };
}

function completionIn(projectDir: string): CompletionFn {
	return (prompt, systemPrompt, label) =>
		runOneShotLLM({ prompt, systemPrompt, projectDir, timeoutMs: COMPLETION_TIMEOUT_MS, debugLabel: label });
}

/** A proposed scale for the project; `complete` stands in for the person's model in tests. */
export async function handleRefineScale(
	raw: unknown,
	complete?: CompletionFn,
): Promise<IPCResult<TimeScaleProposal>> {
	const request = parseRefineRequest(raw);
	if (typeof request === "string") return { success: false, error: request };
	const board = await boardOf(request.projectId);
	if (typeof board === "string") return { success: false, error: board };
	const result = await refineScale({
		tasks: board.tasks,
		current: request.scale,
		appLanguage: getAppLanguage(),
		complete: complete ?? completionIn(board.projectDir),
	});
	return typeof result === "string" ? { success: false, error: result } : { success: true, data: result };
}

export function registerTimeRangesHandlers(): void {
	ipcMain.handle(IPC_CHANNELS.TIME_RANGES_REFINE_SCALE, (_, request: unknown) => handleRefineScale(request));
}
