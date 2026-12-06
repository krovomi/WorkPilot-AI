/**
 * The IPC of « Affiner avec l'IA » revalidates what the renderer sends (S6):
 * a project id and a six-level scale, read like saved settings. The cards are
 * read here, from the project or the server, never sent by the renderer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import type { Task } from "../../../shared/types";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	projects: new Map<string, { id: string; path: string }>(),
	tasks: [] as unknown[],
	server: new Set<string>(),
	remote: vi.fn(),
	oneShot: vi.fn(),
}));

vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(channel, fn) },
}));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => state.projects.get(id), getTasks: () => state.tasks },
}));
vi.mock("../../server-projects", () => ({
	getServerProject: (id: unknown) => (state.server.has(id as string) ? { id, path: "/user-data/mirror" } : undefined),
}));
vi.mock("../../remote-board", () => ({ getRemoteTasks: state.remote }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "fr" }));
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: state.oneShot }));

import { handleRefineScale, parseRefineRequest, registerTimeRangesHandlers } from "../time-ranges-handlers";

const SCALE = [
	[1, 2],
	[2, 4],
	[3, 6],
	[6, 12],
	[12, 24],
	[21, 42],
];
const ANSWER = JSON.stringify({
	scale: { "1": [1, 3], "2": [2, 5], "3": [4, 8], "5": [7, 14], "8": [12, 26], "13": [20, 45] },
	summary: "ok",
});

function card(id: string, points: number): Task {
	return {
		id,
		projectId: "p",
		title: `Card ${id}`,
		description: "",
		status: "done",
		updatedAt: new Date("2026-12-01T10:00:00Z"),
		metadata: { smartEstimate: { complexityScore: points } },
	} as unknown as Task;
}

beforeEach(() => {
	state.projects.clear();
	state.server.clear();
	state.projects.set("p", { id: "p", path: "/work/p" });
	state.tasks = [card("a", 3)];
	state.remote.mockReset();
	state.oneShot.mockReset();
});

describe("parseRefineRequest", () => {
	it("refuses what the renderer may not send", () => {
		expect(parseRefineRequest(null)).toBe("Invalid request");
		expect(parseRefineRequest([])).toBe("Invalid request");
		expect(parseRefineRequest({ projectId: "", scale: SCALE })).toBe("Invalid project id");
		expect(parseRefineRequest({ projectId: "x".repeat(201), scale: SCALE })).toBe("Invalid project id");
		expect(parseRefineRequest({ projectId: "p", scale: SCALE.slice(1) })).toBe("Invalid scale");
		expect(parseRefineRequest({ projectId: "p", scale: "1-2" })).toBe("Invalid scale");
	});

	it("reads the scale like saved settings: an odd level becomes the default", () => {
		const request = parseRefineRequest({ projectId: "p", scale: [[1, 2], "x", [3, 6], [6, 12], [12, 24], [5000, -1]] });
		expect(request).toEqual({
			projectId: "p",
			scale: [
				[1, 2],
				[2, 4],
				[3, 6],
				[6, 12],
				[12, 24],
				[21, 42],
			],
		});
	});
});

describe("handleRefineScale", () => {
	it("reads the local project's cards and asks the person's model in its folder", async () => {
		state.oneShot.mockResolvedValue(ANSWER);
		const result = await handleRefineScale({ projectId: "p", scale: SCALE });
		expect(result).toMatchObject({ success: true, data: { cards: 1, summary: "ok" } });
		expect(state.oneShot).toHaveBeenCalledWith(expect.objectContaining({ projectDir: "/work/p", debugLabel: "time-scale-refine" }));
	});

	it("reads a server project's cards from the server", async () => {
		state.server.add("s");
		state.remote.mockResolvedValue({ success: true, data: [card("r", 5)] });
		const complete = vi.fn(async () => ANSWER);
		expect(await handleRefineScale({ projectId: "s", scale: SCALE }, complete)).toMatchObject({ success: true });
		state.remote.mockResolvedValue({ success: false, error: "down" });
		expect(await handleRefineScale({ projectId: "s", scale: SCALE }, complete)).toEqual({
			success: false,
			error: "server_unreachable",
		});
	});

	it("says why there is no proposal", async () => {
		expect(await handleRefineScale({ projectId: "p" })).toEqual({ success: false, error: "Invalid scale" });
		expect(await handleRefineScale({ projectId: "gone", scale: SCALE })).toEqual({ success: false, error: "unknown_project" });
		state.tasks = [];
		expect(await handleRefineScale({ projectId: "p", scale: SCALE }, vi.fn())).toEqual({ success: false, error: "no_cards" });
	});

	it("is registered on its channel", async () => {
		registerTimeRangesHandlers();
		const handler = state.handlers.get(IPC_CHANNELS.TIME_RANGES_REFINE_SCALE);
		state.oneShot.mockResolvedValue(null);
		expect(await handler?.({}, { projectId: "p", scale: SCALE })).toEqual({ success: false, error: "no_answer" });
	});
});
