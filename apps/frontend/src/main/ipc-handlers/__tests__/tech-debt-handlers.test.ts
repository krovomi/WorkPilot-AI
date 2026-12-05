/**
 * Tech debt: a local project is scanned and listed by the runner, which
 * answers with its last JSON line; a server project's scan runs on the
 * server and its list is read from the report the server saved.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	serverProjectAtPath: vi.fn((p: string): unknown => (p === "/server/proj" ? { id: "sp" } : null)),
	runServerAnalysis: vi.fn(async () => ({ items: 3 })),
	serverAnalysisReport: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("../server-analyses", () => ({
	serverProjectAtPath: h.serverProjectAtPath,
	runServerAnalysis: h.runServerAnalysis,
	serverAnalysisReport: h.serverAnalysisReport,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerTechDebtHandlers } from "../tech-debt-handlers";

function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => fakeProcess(run));
}
const call = (channel: string, req: unknown) => h.handlers.get(channel)?.({}, req);
const backend = path.resolve("/app/frontend", "..", "backend");

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	h.runServerAnalysis.mockClear();
	h.serverAnalysisReport.mockReset().mockResolvedValue(null);
	registerTechDebtHandlers();
});

describe("techDebt:scan", () => {
	it("needs a project", async () => {
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, {})).rejects.toThrow("projectPath is required");
	});

	it("scans a local project with the runner", async () => {
		next({ stdout: 'scanning\n{"result":{"items":[]}}\n' });
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, { projectPath: "/work/repo" })).resolves.toEqual({
			result: { items: [] },
		});
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "tech_debt_runner.py"), "--project-path", "/work/repo", "--command", "scan"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
	});

	it("runs a server project's scan on the server", async () => {
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, { projectPath: "/server/proj" })).resolves.toEqual({
			result: { items: 3 },
		});
		expect(h.runServerAnalysis).toHaveBeenCalledWith({ id: "sp" }, "tech-debt", {});
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuses on the runner's error, its exit code, unreadable output or a failure to start", async () => {
		const req = { projectPath: "/work/repo" };
		next({ stdout: '{"error":"not a repository"}', code: 1 });
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, req)).rejects.toThrow("not a repository");
		next({ stdout: '{"result":{}}', stderr: "Traceback", code: 2 });
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, req)).rejects.toThrow("tech_debt_runner exited with 2: Traceback");
		next({ stdout: "nope" });
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, req)).rejects.toThrow("Failed to parse runner output");
		next({});
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, req)).rejects.toThrow("Failed to parse runner output");
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.TECH_DEBT_SCAN, req)).rejects.toThrow("ENOENT");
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
		await call(IPC_CHANNELS.TECH_DEBT_SCAN, { projectPath: "/work/repo" });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("techDebt:listItems", () => {
	it("needs a project", async () => {
		await expect(call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, {})).rejects.toThrow("projectPath is required");
	});

	it("lists a local project's items, from a minimum score when given", async () => {
		next({ stdout: '{"result":{"items":[1]}}' });
		await expect(call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/work/repo" })).resolves.toEqual({
			result: { items: [1] },
		});
		next({ stdout: '{"result":{"items":[]}}' });
		await call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/work/repo", minScore: 2.5 });
		expect(h.spawn.mock.calls[0][1].slice(1)).toEqual(["--project-path", "/work/repo", "--command", "list"]);
		expect(h.spawn.mock.calls[1][1].slice(-2)).toEqual(["--min-score", "2.5"]);
	});

	it("reads a server project's list from the saved report, filtered by score", async () => {
		h.serverAnalysisReport.mockResolvedValueOnce({
			report: {
				items: [{ roi: 1 }, { roi: 4 }, {}, null],
				trend: [{ at: "d1" }],
				summary: { total: 2 },
			},
		});
		await expect(
			call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/server/proj", minScore: 2 }),
		).resolves.toEqual({
			result: { items: [{ roi: 4 }], trend: [{ at: "d1" }], summary: { total: 2 } },
		});
		expect(h.serverAnalysisReport).toHaveBeenCalledWith({ id: "sp" }, "tech-debt");
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("lists nothing for a server project not scanned yet, or with a report of another shape", async () => {
		const empty = { result: { items: [], trend: [], summary: {} } };
		await expect(call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/server/proj" })).resolves.toEqual(empty);
		h.serverAnalysisReport.mockResolvedValueOnce({ report: "text" });
		await expect(
			call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/server/proj", minScore: "x" }),
		).resolves.toEqual(empty);
		h.serverAnalysisReport.mockResolvedValueOnce({ report: { items: "many", trend: {} } });
		await expect(call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/server/proj" })).resolves.toEqual(empty);
		h.serverAnalysisReport.mockResolvedValueOnce({ report: { items: [{ roi: -1 }] } });
		await expect(call(IPC_CHANNELS.TECH_DEBT_LIST_ITEMS, { projectPath: "/server/proj" })).resolves.toEqual(empty);
	});
});
