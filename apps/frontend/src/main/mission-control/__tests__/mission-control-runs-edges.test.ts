// @vitest-environment node
/**
 * Mission Control's edges: a start the backend refuses, a CLI run that goes
 * on without a throwaway spec folder when none can be made, and every run
 * stopped at once. The backend and the model are stand-ins.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ failTemp: false, warn: vi.fn() }));
vi.mock("../../app-logger", () => ({
	logger: { warn: world.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("node:fs", async () => {
	const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
	return {
		...actual,
		mkdtempSync: (...args: Parameters<typeof actual.mkdtempSync>) => {
			if (world.failTemp) throw new Error("ENOSPC: no space left on device");
			return actual.mkdtempSync(...args);
		},
	};
});

import type { OneShotLLMOptions } from "../../oneshot-llm";
import {
	isRunning,
	type MissionControlDeps,
	startMissionControlAgent,
	stopAllMissionControlRuns,
} from "../mission-control-runs";

const AGENT = { provider: "anthropic", model: "m", role: "coder", current_task: "" };

function backend(agent: Record<string, unknown>, startAnswer: { success: boolean; error?: string } = { success: true }) {
	const paths: string[] = [];
	const backendFetch = vi.fn(async (path: string) => {
		paths.push(path);
		if (path.endsWith("/start")) return startAnswer;
		if (path.endsWith("/update")) return { success: true };
		return { success: true, agent };
	}) as unknown as MissionControlDeps["backendFetch"];
	return { paths, backendFetch };
}

const hanging = () =>
	vi.fn(
		(options: OneShotLLMOptions) =>
			new Promise<string | null>((resolve) => {
				options.signal?.addEventListener("abort", () => resolve(null));
			}),
	);

afterEach(() => {
	world.failTemp = false;
	world.warn.mockReset();
	stopAllMissionControlRuns();
});

describe("startMissionControlAgent's edges", () => {
	it("answers the backend's refusal to start, and runs nothing", async () => {
		const { backendFetch } = backend(AGENT, { success: false, error: "Agent is busy" });
		const runOneShotLLM = vi.fn();
		await expect(startMissionControlAgent({ backendFetch, runOneShotLLM }, "abc12345", "x")).resolves.toEqual({
			success: false,
			error: "Agent is busy",
		});
		expect(runOneShotLLM).not.toHaveBeenCalled();
	});

	it("runs a CLI provider without a spec folder when none can be made, and says so", async () => {
		world.failTemp = true;
		const { backendFetch } = backend({ ...AGENT, provider: "pi" });
		let seen: OneShotLLMOptions | undefined;
		const runOneShotLLM = vi.fn(async (options: OneShotLLMOptions) => {
			seen = options;
			return "ok";
		});
		await startMissionControlAgent({ backendFetch, runOneShotLLM }, "abc12345", "x", "/projects/demo");
		await vi.waitFor(() => expect(runOneShotLLM).toHaveBeenCalled());
		expect(seen?.projectDir).toBe("/projects/demo");
		expect(seen?.specDir).toBeUndefined();
		expect(world.warn).toHaveBeenCalledWith(
			"[MissionControl] Could not create a spec directory:",
			new Error("ENOSPC: no space left on device"),
		);
	});

	it("stops every run at once", async () => {
		const { backendFetch } = backend(AGENT);
		const runOneShotLLM = hanging();
		await startMissionControlAgent({ backendFetch, runOneShotLLM }, "aaaa1111", "x");
		await startMissionControlAgent({ backendFetch, runOneShotLLM }, "bbbb2222", "y");
		await vi.waitFor(() => expect(runOneShotLLM).toHaveBeenCalledTimes(2));
		expect(isRunning("aaaa1111") && isRunning("bbbb2222")).toBe(true);
		stopAllMissionControlRuns();
		expect(isRunning("aaaa1111") || isRunning("bbbb2222")).toBe(false);
	});
});
