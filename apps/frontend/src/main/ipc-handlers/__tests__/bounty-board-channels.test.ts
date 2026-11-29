/**
 * Bounty Board channels: a round starts only on a spec of the project and
 * with contestants, hands each contestant's profile and prompt to the runner
 * in its own position, and answers with the runner's last JSON line; the
 * archives are the round reports saved in the spec, newest first.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../services/credential-manager.js", () => ({
	credentialManager: { getEnvironmentVariables: () => ({}) },
}));
vi.mock("../github/utils/runner-env.js", () => ({
	getRunnerEnv: async (extra: Record<string, string>) => ({ ...extra, SELECTED_LLM_PROVIDER: "x" }),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { buildContestantEnv, registerBountyBoardHandlers } from "../bounty-board-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, req: unknown) => h.handlers.get(channel)?.({}, req);
const root = mkdtempSync(path.join(tmpdir(), "bounty-channels-"));
const specDir = path.join(root, ".workpilot", "specs", "001-login");
mkdirSync(specDir, { recursive: true });
mkdirSync(path.join(root, ".workpilot", "specs", "002-empty"), { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const backend = path.resolve("/app/frontend", "..", "backend");
const one = [{ provider: "openai", model: "gpt-5" }];
const start = (extra: Record<string, unknown>) =>
	call(C.BOUNTY_BOARD_START, { projectPath: root, specId: "001-login", contestants: one, ...extra });

function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => fakeProcess(run));
}
function args(n = 0): string[] {
	return h.spawn.mock.calls[n][1];
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	registerBountyBoardHandlers();
});

describe("bountyBoard:start", () => {
	it("refuses without a project and spec, an unknown spec, or without contestants", async () => {
		await expect(call(C.BOUNTY_BOARD_START, { projectPath: root })).rejects.toThrow(
			"projectPath and specId are required",
		);
		await expect(start({ specId: "../001-login" })).rejects.toThrow('Unknown spec "../001-login" in this project');
		await expect(start({ contestants: [] })).rejects.toThrow("At least one contestant is required");
		await expect(start({ contestants: "all" })).rejects.toThrow("At least one contestant is required");
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("runs the round in the backend with every contestant's environment and answers its result", async () => {
		next({ stdout: 'round 1\n{"result":{"winner":0}}\n' });
		await expect(start({})).resolves.toEqual({ result: { winner: 0 } });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[
				path.resolve(backend, "runners", "bounty_board_runner.py"),
				"--project-path",
				root,
				"--spec-id",
				"001-login",
				"--contestants",
				"openai:gpt-5",
			],
			{ cwd: backend, env: { PYTHONPATH: backend } },
		);
	});

	it("hands a single contestant's profile and prompt to the runner too", async () => {
		next({ stdout: '{"result":{}}' });
		await start({ contestants: [{ provider: "openai", model: "gpt-5", profileId: "work", promptOverride: "Be terse" }] });
		expect(args().slice(7)).toEqual(["--profiles", "work", "--prompt-overrides", "Be terse"]);
	});

	it("keeps every contestant's prompt in its own position, whatever pipes it holds", async () => {
		next({ stdout: '{"result":{}}' });
		await start({
			contestants: [
				{ provider: "a", model: "1", promptOverride: "split || here |" },
				{ provider: "b", model: "2" },
				{ provider: "c", model: "3", promptOverride: "| x|||y " },
			],
		});
		expect(args().slice(7)).toEqual(["--prompt-overrides", "split | here |||| x|y"]);
		expect(args()[6]).toBe("a:1,b:2,c:3");
		// Read back as the runner does: split on `||`, one entry per contestant.
		expect(args()[8].split("||").map((t) => t.trim())).toEqual(["split | here", "", "x|y"]);
	});

	it("names no profile or prompt when no contestant has one", async () => {
		next({ stdout: '{"result":{}}' });
		await start({ contestants: [one[0], { provider: "google", model: "g", profileId: "", promptOverride: "" }] });
		expect(args()).not.toContain("--profiles");
		expect(args()).not.toContain("--prompt-overrides");
	});

	it("refuses on the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"spec has no plan"}', code: 1 });
		await expect(start({})).rejects.toThrow("spec has no plan");
		next({ stdout: '{"result":{}}', stderr: "Traceback", code: 3 });
		await expect(start({})).rejects.toThrow("bounty_board_runner exited with 3: Traceback");
		next({ stdout: "not json" });
		await expect(start({})).rejects.toThrow("Failed to parse runner output");
		next({});
		await expect(start({})).rejects.toThrow("(stdout=)");
		next({ error: new Error("ENOENT python") });
		await expect(start({})).rejects.toThrow("ENOENT python");
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: '{"result":{}}' });
		await start({});
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("bountyBoard:listArchives", () => {
	it("lists nothing without a project and spec, for an unknown spec, or a spec with no round yet", async () => {
		const list = (req: unknown) => call(C.BOUNTY_BOARD_LIST_ARCHIVES, req);
		await expect(list({ projectPath: root })).resolves.toEqual({ archives: [] });
		await expect(list({ projectPath: root, specId: "../x" })).resolves.toEqual({ archives: [] });
		await expect(list({ projectPath: root, specId: "002-empty" })).resolves.toEqual({ archives: [] });
	});

	it("reads the saved rounds newest first, skipping files that are not reports", async () => {
		const bounty = path.join(specDir, "bounty");
		mkdirSync(bounty, { recursive: true });
		writeFileSync(path.join(bounty, "2026-11-01.json"), '{"round":1}');
		writeFileSync(path.join(bounty, "2026-11-20.json"), '{"round":2}');
		writeFileSync(path.join(bounty, "2026-11-25.json"), "{broken");
		writeFileSync(path.join(bounty, "notes.txt"), "hi");
		await expect(call(C.BOUNTY_BOARD_LIST_ARCHIVES, { projectPath: root, specId: "001-login" })).resolves.toEqual({
			archives: [{ round: 2 }, { round: 1 }],
		});
	});
});

describe("buildContestantEnv", () => {
	it("asks no credentials for a contestant that names no provider", async () => {
		await expect(buildContestantEnv([{ model: "m" } as never], { A: "1" })).resolves.toEqual({ A: "1" });
	});
});
