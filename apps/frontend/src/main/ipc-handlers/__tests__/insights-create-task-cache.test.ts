/**
 * A card made from an Insights suggestion is on the board at the next load:
 * the handler drops the project's cached card list after writing the spec.
 * The cache (3 s) used to answer the board's reload with the list read
 * before the card existed, so the card only showed up after a manual refresh.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	project: null as null | Record<string, unknown>,
	invalidateTasksCache: vi.fn(),
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, fn),
		on: vi.fn(),
	},
}));
vi.mock("../server-feature-files", () => ({ featureProject: () => mocks.project }));
vi.mock("../../project-store", () => ({
	projectStore: { invalidateTasksCache: mocks.invalidateTasksCache },
}));
vi.mock("../../insights-service", () => ({ insightsService: { on: vi.fn() } }));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerInsightsHandlers } from "../insights-handlers";

describe("INSIGHTS_CREATE_TASK", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "insights-task-"));
		mocks.handlers.clear();
		mocks.invalidateTasksCache.mockClear();
		mocks.project = { id: "p1", path: dir, autoBuildPath: ".workpilot" };
		registerInsightsHandlers(() => null);
	});

	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const create = () =>
		mocks.handlers.get(IPC_CHANNELS.INSIGHTS_CREATE_TASK)?.(
			{},
			"p1",
			"Add a CONTRIBUTING guide",
			"Explain how to run the tests.",
		) as Promise<{ success: boolean; data?: { specId: string } }>;

	it("drops the cached card list once the spec is written", async () => {
		const result = await create();

		expect(result.success).toBe(true);
		expect(result.data?.specId).toBe("001-add-a-contributing-guide");
		expect(mocks.invalidateTasksCache).toHaveBeenCalledWith("p1");
	});

	it("keeps the cache when no spec could be written", async () => {
		mocks.project = { id: "p1", path: dir };

		const result = await create();

		expect(result.success).toBe(false);
		expect(mocks.invalidateTasksCache).not.toHaveBeenCalled();
	});
});
