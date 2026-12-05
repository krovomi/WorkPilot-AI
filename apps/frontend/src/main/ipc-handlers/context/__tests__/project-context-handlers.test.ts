/**
 * Project context: a local project's index is read from its file and its
 * memories from the shared brain, and a refresh reruns the analyzer; a server
 * project's context and rebuild come from the server.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeProcess, type FakeRun } from "../../__tests__/fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	spawn: vi.fn(),
	projects: new Map<string, { id: string; path: string; remote?: boolean }>(),
	source: "/src/backend" as string | null,
	memoryStatus: vi.fn(async (): Promise<unknown> => ({ ready: true })),
	memories: vi.fn(async (..._args: unknown[]): Promise<unknown> => [{ id: "m1" }]),
	pull: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
	fetchMemories: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true })),
	rebuild: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true, data: { rebuilt: true } })),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../../env-utils", () => ({ getAugmentedEnv: () => ({ PATH: "/bin" }) }));
vi.mock("../../../python-detector", () => ({ parsePythonCommand: () => ["py", ["-3"]] }));
vi.mock("../../../python-env-manager", () => ({ getConfiguredPythonPath: () => "py -3" }));
vi.mock("../../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => h.source }));
vi.mock("../../server-feature-files", () => ({ featureProject: (id: string) => h.projects.get(id) ?? null }));
vi.mock("../brain-memory", () => ({
	fetchBrainMemoryStatus: h.memoryStatus,
	loadBrainMemories: h.memories,
}));
vi.mock("../server-context", () => ({
	pullServerIndex: h.pull,
	fetchServerMemories: h.fetchMemories,
	mirroredIndex: () => ({ mirrored: true }),
	rebuildServerIndex: h.rebuild,
}));

import { AUTO_BUILD_PATHS, IPC_CHANNELS } from "../../../../shared/constants";
import { registerProjectContextHandlers } from "../project-context-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, id: string) => h.handlers.get(channel)?.({}, id);
const root = mkdtempSync(path.join(tmpdir(), "project-context-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const indexFile = path.join(root, AUTO_BUILD_PATHS.PROJECT_INDEX);
const writeIndex = (text: string) => {
	mkdirSync(path.dirname(indexFile), { recursive: true });
	writeFileSync(indexFile, text);
};

function next(run: FakeRun, onSpawn?: () => void) {
	h.spawn.mockImplementationOnce(() => {
		onSpawn?.();
		return fakeProcess(run);
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.projects.clear();
	h.projects.set("local", { id: "local", path: root });
	h.projects.set("srv", { id: "srv", path: "/mirror/srv", remote: true });
	h.source = "/src/backend";
	h.memoryStatus.mockClear();
	h.memories.mockClear();
	rmSync(indexFile, { force: true });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerProjectContextHandlers(() => null);
});

describe("context:get", () => {
	it("refuses a project it does not know", async () => {
		await expect(call(C.CONTEXT_GET, "ghost")).resolves.toEqual({ success: false, error: "Project not found" });
		await expect(call(C.CONTEXT_REFRESH_INDEX, "ghost")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("reads a local project's index and its 20 latest memories", async () => {
		writeIndex('{"services":{}}');
		await expect(call(C.CONTEXT_GET, "local")).resolves.toEqual({
			success: true,
			data: {
				projectIndex: { services: {} },
				memoryStatus: { ready: true },
				memoryState: null,
				recentMemories: [{ id: "m1" }],
				isLoading: false,
			},
		});
		expect(h.memories).toHaveBeenCalledWith(root, 20);
	});

	it("has no index when its file is missing or unreadable", async () => {
		const index = async () => ((await call(C.CONTEXT_GET, "local")) as { data: { projectIndex: unknown } }).data.projectIndex;
		await expect(index()).resolves.toBeNull();
		writeIndex("{not json");
		await expect(index()).resolves.toBeNull();
	});

	it("answers the brain's failure", async () => {
		h.memoryStatus.mockRejectedValueOnce(new Error("vault locked"));
		await expect(call(C.CONTEXT_GET, "local")).resolves.toEqual({ success: false, error: "vault locked" });
		h.memories.mockRejectedValueOnce("gone");
		await expect(call(C.CONTEXT_GET, "local")).resolves.toEqual({
			success: false,
			error: "Failed to load project context",
		});
	});

	it("reads a server project's index and memories from the server", async () => {
		h.fetchMemories.mockResolvedValueOnce({ success: true, data: { status: { n: 2 }, memories: ["a"] } });
		await expect(call(C.CONTEXT_GET, "srv")).resolves.toEqual({
			success: true,
			data: { projectIndex: { mirrored: true }, memoryStatus: { n: 2 }, memoryState: null, recentMemories: ["a"], isLoading: false },
		});
		expect(h.fetchMemories).toHaveBeenCalledWith(h.projects.get("srv"), { limit: 20 });
	});

	it("answers when the server's index or memories cannot be had", async () => {
		h.pull.mockResolvedValueOnce("index refused");
		await expect(call(C.CONTEXT_GET, "srv")).resolves.toEqual({ success: false, error: "index refused" });
		h.fetchMemories.mockResolvedValueOnce({ success: false, error: "403" });
		await expect(call(C.CONTEXT_GET, "srv")).resolves.toEqual({ success: false, error: "403" });
		h.fetchMemories.mockResolvedValueOnce({ success: true });
		await expect(call(C.CONTEXT_GET, "srv")).resolves.toEqual({ success: false, error: "Server unavailable" });
	});
});

describe("context:refreshIndex", () => {
	it("rebuilds a server project's index on the server", async () => {
		await expect(call(C.CONTEXT_REFRESH_INDEX, "srv")).resolves.toEqual({ success: true, data: { rebuilt: true } });
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("needs the backend source", async () => {
		h.source = null;
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({
			success: false,
			error: "Auto-build source path not configured",
		});
	});

	it("reruns the analyzer into the project's index file and answers the new index", async () => {
		next({ stdout: "analyzed" }, () => writeIndex('{"fresh":true}'));
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({ success: true, data: { fresh: true } });
		expect(h.spawn).toHaveBeenCalledWith(
			"py",
			["-3", path.join("/src/backend", "analyzer.py"), "--project-dir", root, "--output", indexFile],
			{ cwd: root, env: { PATH: "/bin", PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } },
		);
	});

	it("answers an analyzer that wrote no index", async () => {
		next({});
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({
			success: false,
			error: "Failed to generate project index",
		});
	});

	it("answers the analyzer's failure with its stderr, else its stdout, or its failure to start", async () => {
		next({ stdout: "partial", stderr: "Traceback", code: 1 });
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({
			success: false,
			error: "Analyzer exited with code 1: Traceback",
		});
		next({ stdout: "only stdout", code: 2 });
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({
			success: false,
			error: "Analyzer exited with code 2: only stdout",
		});
		next({ error: new Error("ENOENT") });
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({ success: false, error: "ENOENT" });
	});

	it("answers a failure that is not an error", async () => {
		h.spawn.mockImplementationOnce(() => {
			throw "no spawn";
		});
		await expect(call(C.CONTEXT_REFRESH_INDEX, "local")).resolves.toEqual({
			success: false,
			error: "Failed to refresh project index",
		});
	});
});
