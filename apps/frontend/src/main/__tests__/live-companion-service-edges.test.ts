/**
 * The Live Companion service at its edges: a watcher that fails, the
 * settings changed while it runs, changes queued behind a running analysis,
 * a runner that cannot start, and stored suggestions or proposals that are
 * gone or unreadable.
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => {
	const fs = require("node:fs") as typeof import("node:fs");
	const nodeOs = require("node:os") as typeof import("node:os");
	const nodePath = require("node:path") as typeof import("node:path");
	return {
		home: fs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), "wp-companion-edges-")),
		watchers: [] as unknown[],
		watchFails: false,
		procs: [] as unknown[],
		envFails: false,
		content: { text: "+x", kind: "diff" as "diff" | "file" },
		packaged: false,
		appPath: "/nowhere/app",
		hideRunner: false,
	};
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (file: import("node:fs").PathLike) =>
		world.hideRunner && String(file).endsWith("live_companion_runner.py") ? false : actual.existsSync(file);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	const patched = { ...actual, homedir: () => world.home };
	return { ...patched, default: patched };
});
vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => world.appPath,
	},
}));
vi.mock("../utils/python-runner-env", () => ({
	pythonRunnerEnv: vi.fn(async () => {
		if (world.envFails) throw new Error("no provider");
		return {};
	}),
}));
vi.mock("../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("chokidar", () => ({
	watch: vi.fn(() => {
		if (world.watchFails) throw new Error("ENOSPC");
		const { EventEmitter: Emitter } = require("node:events") as typeof import("node:events");
		const watcher = Object.assign(new Emitter(), { close: vi.fn(async () => undefined) });
		world.watchers.push(watcher);
		return watcher;
	}),
}));
vi.mock("../live-companion-watch", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../live-companion-watch")>();
	const legacy = (value: unknown) => Array.isArray(value) && value[0] === "LEGACY";
	return {
		...actual,
		isLegacyWatchPatterns: legacy,
		isLegacyIgnorePatterns: legacy,
		readChangeContent: () => world.content,
	};
});
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const { EventEmitter: Emitter } = await import("node:events");
	const spawn = () => {
		const proc = Object.assign(new Emitter(), {
			pid: 4242,
			stdout: new Emitter(),
			stderr: new Emitter(),
			stdin: Object.assign(new Emitter(), { end: () => undefined }),
			kill: vi.fn(() => true),
		});
		world.procs.push(proc);
		return proc;
	};
	return { ...actual, spawn, default: { ...actual, spawn } };
});

import type { CompanionState, FileChangeEvent } from "../../shared/types/live-companion";
import { LiveCompanionService } from "../live-companion-service";

type Proc = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: ReturnType<typeof vi.fn> };
type Watcher = EventEmitter & { close: ReturnType<typeof vi.fn> };
type Internals = {
	state: CompanionState;
	pendingChanges: FileChangeEvent[];
	activeProcess: unknown;
	takeoverCheckInterval: unknown;
	fileActivityMap: Map<string, { lastChange: number; changeCount: number }>;
	lastActivity: number;
	analyzePendingChanges(projectDir: string): Promise<void>;
	handleRunnerOutput(projectDir: string, stdout: string, stderr: string, code: number | null): void;
	checkForTakeover(config: ReturnType<LiveCompanionService["getConfig"]>): void;
};

const CONFIG_DIR = () => path.join(world.home, ".workpilot", "live_companion");
const EVENT = "LIVE_COMPANION_EVENT:";

let project: string;
let backend: string;
let service: LiveCompanionService;
let internals: Internals;

function change(file = "src/a.ts"): FileChangeEvent {
	return {
		file_path: file,
		change_type: "modified",
		diff: "+x",
		content_kind: "diff",
		language: "TypeScript",
		timestamp: "2026-11-28T10:00:00Z",
	};
}

function store(name: string, data: unknown): void {
	mkdirSync(CONFIG_DIR(), { recursive: true });
	writeFileSync(path.join(CONFIG_DIR(), name), typeof data === "string" ? data : JSON.stringify(data), "utf-8");
}

beforeEach(() => {
	rmSync(path.join(world.home, ".workpilot"), { recursive: true, force: true });
	world.watchers = [];
	world.procs = [];
	world.watchFails = false;
	world.envFails = false;
	world.content = { text: "+x", kind: "diff" };
	world.packaged = false;
	world.appPath = "/nowhere/app";
	world.hideRunner = false;
	project = mkdtempSync(path.join(os.tmpdir(), "wp-companion-p-"));
	backend = mkdtempSync(path.join(os.tmpdir(), "wp-companion-b-"));
	mkdirSync(path.join(backend, "runners"));
	writeFileSync(path.join(backend, "runners", "live_companion_runner.py"), "", "utf-8");
	service = new LiveCompanionService();
	internals = service as unknown as Internals;
});

afterEach(() => {
	service.stop();
	vi.useRealTimers();
	rmSync(project, { recursive: true, force: true });
	rmSync(backend, { recursive: true, force: true });
});

afterAll(() => {
	rmSync(world.home, { recursive: true, force: true });
});

describe("config", () => {
	it("replaces the old glob lists by today's defaults", () => {
		store("config.json", { watch_patterns: ["LEGACY"], ignore_patterns: ["LEGACY"] });
		const config = service.getConfig();
		expect(config.watch_patterns).not.toContain("LEGACY");
		expect(config.ignore_patterns).not.toContain("LEGACY");
	});

	it("keeps a list where a list is expected only", () => {
		const config = service.updateConfig({
			watch_patterns: "src" as unknown as string[],
			ignore_patterns: { length: 1 } as unknown as string[],
		});
		expect(Array.isArray(config.watch_patterns)).toBe(true);
		expect(Array.isArray(config.ignore_patterns)).toBe(true);
	});

	it("turning the takeover off or on while it runs stops or restarts its timer", async () => {
		expect(await service.start(project)).toBe(true);
		expect(internals.takeoverCheckInterval).not.toBeNull();
		service.updateConfig({ takeover_enabled: false });
		expect(internals.takeoverCheckInterval).toBeNull();
		service.updateConfig({ takeover_enabled: true });
		expect(internals.takeoverCheckInterval).not.toBeNull();
	});

	it("the takeover timer checks with the current settings", async () => {
		vi.useFakeTimers();
		await service.start(project);
		const check = vi.spyOn(internals, "checkForTakeover");
		await vi.advanceTimersByTimeAsync(15_000);
		expect(check).toHaveBeenCalledTimes(1);
	});
});

describe("watching", () => {
	it("a watcher that cannot start says why, and a running one that fails too", async () => {
		world.watchFails = true;
		expect(await service.start(project)).toBe(false);
		expect(service.getState().last_error).toMatchObject({ message: "ENOSPC", code: "watch_failed" });
		world.watchFails = false;
		expect(await service.start(project)).toBe(true);
		const watcher = world.watchers[0] as Watcher;
		watcher.emit("error", new Error("EACCES"));
		expect(service.getState().last_error?.message).toBe("EACCES");
		watcher.emit("error", "not an Error");
		expect(service.getState().last_error?.message).toBe("not an Error");
	});

	it("a second start stops the first watcher", async () => {
		await service.start(project);
		await service.start(project);
		expect((world.watchers[0] as Watcher).close).toHaveBeenCalled();
	});

	it("counts changes, forgets a deleted file, and ignores a path outside the project", async () => {
		service.updateConfig({ suggestion_enabled: false });
		await service.start(project);
		const watcher = world.watchers[0] as Watcher;
		watcher.emit("change", "src/a.ts");
		watcher.emit("add", "src/b.ts");
		expect(internals.fileActivityMap.has("src/a.ts")).toBe(true);
		watcher.emit("unlink", "src/a.ts");
		expect(internals.fileActivityMap.has("src/a.ts")).toBe(false);
		watcher.emit("change", path.join(project, "..", "elsewhere.ts"));
		expect(service.getState().changes_detected).toBe(3);
	});

	it("waits for the changes to settle, then analyses them once", async () => {
		vi.useFakeTimers();
		service.configure("python3", backend);
		service.updateConfig({ watch_debounce_ms: 1000 });
		await service.start(project);
		const watcher = world.watchers[0] as Watcher;
		watcher.emit("change", "src/a.ts");
		watcher.emit("change", "src/b.ts");
		world.content = { text: "  ", kind: "diff" };
		watcher.emit("change", "src/c.ts"); // nothing new in it: not analysed
		await vi.advanceTimersByTimeAsync(1000);
		expect(world.procs).toHaveLength(1);
	});
});

describe("stopping", () => {
	it("drops the analysis still waiting for the changes to settle", async () => {
		vi.useFakeTimers();
		service.configure("python3", backend);
		await service.start(project);
		(world.watchers[0] as Watcher).emit("change", "src/a.ts");
		service.stop();
		await vi.advanceTimersByTimeAsync(5000);
		expect(world.procs).toHaveLength(0);
	});
});

describe("analysis", () => {
	function running(): void {
		service.configure("python3", backend);
		internals.state = { ...internals.state, active: true, watching_project: project };
	}

	it("does nothing without changes, and waits for the running analysis", async () => {
		running();
		await internals.analyzePendingChanges(project);
		expect(world.procs).toHaveLength(0);
		internals.pendingChanges = [change()];
		await internals.analyzePendingChanges(project);
		internals.pendingChanges = [change("src/b.ts")];
		await internals.analyzePendingChanges(project);
		expect(world.procs).toHaveLength(1);
	});

	it("then runs what was queued behind it", async () => {
		vi.useFakeTimers();
		running();
		internals.pendingChanges = [change()];
		await internals.analyzePendingChanges(project);
		internals.pendingChanges = [change("src/b.ts")];
		const first = world.procs[0] as Proc;
		first.stderr.emit("data", Buffer.from("warning\n"));
		first.stdout.emit("data", Buffer.from(`${EVENT}${JSON.stringify({ type: "complete", data: {} })}\n`));
		first.emit("close", 0);
		first.emit("close", 0); // a second close of the same process changes nothing
		expect(service.getState().analyzing).toBe(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(world.procs).toHaveLength(2);
	});

	it("says python is missing when the runner cannot start", async () => {
		running();
		internals.pendingChanges = [change()];
		await internals.analyzePendingChanges(project);
		(world.procs[0] as Proc).emit("error", new Error("spawn python3 ENOENT"));
		expect(service.getState().last_error).toMatchObject({ message: "spawn python3 ENOENT", code: "python_missing" });
	});

	it("says the backend is missing when no runner is found", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/nowhere/resources", configurable: true });
		vi.spyOn(process, "cwd").mockReturnValue("/nowhere/cwd");
		internals.state = { ...internals.state, active: true, watching_project: project };
		internals.pendingChanges = [change()];
		world.hideRunner = true;
		await internals.analyzePendingChanges(project);
		vi.restoreAllMocks();
		expect(service.getState().last_error?.code).toBe("backend_missing");
	});

	it("finds the backend next to the app", async () => {
		world.appPath = path.join(path.dirname(backend), "app");
		const linked = path.join(path.dirname(backend), "backend");
		rmSync(linked, { recursive: true, force: true });
		mkdirSync(path.join(linked, "runners"), { recursive: true });
		writeFileSync(path.join(linked, "runners", "live_companion_runner.py"), "", "utf-8");
		vi.spyOn(process, "cwd").mockReturnValue("/nowhere/cwd");
		internals.state = { ...internals.state, active: true, watching_project: project };
		internals.pendingChanges = [change()];
		try {
			await internals.analyzePendingChanges(project);
		} finally {
			vi.restoreAllMocks();
			rmSync(linked, { recursive: true, force: true });
		}
		expect(world.procs).toHaveLength(1);
	});

	it("says why its environment could not be built, and drops a run for a project no longer watched", async () => {
		running();
		world.envFails = true;
		internals.pendingChanges = [change()];
		await internals.analyzePendingChanges(project);
		expect(service.getState().last_error).toMatchObject({ message: "no provider", code: "env_failed" });
		world.envFails = false;
		internals.pendingChanges = [change()];
		internals.state = { ...internals.state, watching_project: "" };
		await internals.analyzePendingChanges(project);
		expect(world.procs).toHaveLength(0);
	});

	it("a stop kills the running analysis", async () => {
		running();
		internals.pendingChanges = [change()];
		await internals.analyzePendingChanges(project);
		service.stop();
		expect((world.procs[0] as Proc).kill).toHaveBeenCalled();
	});

	it("skips an event line that is not JSON", () => {
		internals.handleRunnerOutput(project, `${EVENT}{broken\n${EVENT}${JSON.stringify({ type: "progress" })}`, "", 0);
		expect(service.getState().last_error).toBeNull();
	});
});

describe("stored suggestions and proposals", () => {
	it("applying a suggestion or accepting a proposal counts it", () => {
		store("suggestions.json", { suggestions: [{ suggestion_id: "s1", status: "active" }] });
		store("takeovers.json", { takeovers: [{ proposal_id: "t1", status: "proposed" }] });
		expect(service.applySuggestion("s1")).toBe(true);
		expect(service.acceptTakeover("t1")).toBe(true);
		expect(service.getState()).toMatchObject({ suggestions_accepted: 1, takeovers_accepted: 1 });
		expect(service.applySuggestion("s2")).toBe(false);
		expect(service.acceptTakeover("t2")).toBe(false);
		expect(service.getState()).toMatchObject({ suggestions_accepted: 1, takeovers_accepted: 1 });
	});

	it("nothing is found in files that are missing, empty or unreadable", () => {
		expect(service.dismissSuggestion("s1")).toBe(false);
		expect(service.declineTakeover("t1")).toBe(false);
		store("suggestions.json", {});
		store("takeovers.json", {});
		expect(service.dismissSuggestion("s1")).toBe(false);
		expect(service.declineTakeover("t1")).toBe(false);
		expect(service.getSuggestions(project)).toEqual([]);
		expect(service.getTakeovers(project)).toEqual([]);
		store("suggestions.json", "{broken");
		store("takeovers.json", "{broken");
		expect(service.dismissSuggestion("s1")).toBe(false);
		expect(service.declineTakeover("t1")).toBe(false);
	});

	it("a suggestion without a project belongs to none", () => {
		store("suggestions.json", { suggestions: [{ suggestion_id: "s1", status: "active" }] });
		expect(service.getSuggestions(project)).toEqual([]);
	});

	it("a store that cannot be written loses the new item, not the session", () => {
		store("suggestions.json", { suggestions: null });
		store("takeovers.json", { takeovers: null });
		internals.handleRunnerOutput(
			project,
			`${EVENT}${JSON.stringify({ type: "complete", data: { suggestions: [{ suggestion_id: "n1", status: "active" }] } })}`,
			"",
			0,
		);
		expect(service.getSuggestions(project)).toHaveLength(1);
		rmSync(path.join(world.home, ".workpilot"), { recursive: true, force: true });
		writeFileSync(path.join(world.home, ".workpilot"), "a file", "utf-8");
		try {
			internals.handleRunnerOutput(
				project,
				`${EVENT}${JSON.stringify({ type: "complete", data: { suggestions: [{ suggestion_id: "n2", status: "active" }] } })}`,
				"",
				0,
			);
			internals.state = { ...internals.state, active: true, watching_project: project };
			const at = Date.now() - 600_000;
			internals.fileActivityMap.set("src/a.ts", { lastChange: at, changeCount: 5 });
			internals.lastActivity = at;
			expect(() => internals.checkForTakeover(service.getConfig())).not.toThrow();
			expect(service.getState().takeovers_proposed).toBe(1);
		} finally {
			rmSync(path.join(world.home, ".workpilot"), { force: true });
		}
	});
});

describe("takeover", () => {
	it("is not checked while off or stopped, nor after a pause with no edit", () => {
		const config = service.getConfig();
		internals.lastActivity = 0;
		internals.checkForTakeover({ ...config, takeover_enabled: false });
		internals.checkForTakeover(config); // not active
		internals.state = { ...internals.state, active: true, watching_project: project };
		internals.checkForTakeover(config); // no file edited
		expect(service.getState().takeovers_proposed).toBe(0);
	});

	it("proposes the file edited last", () => {
		internals.state = { ...internals.state, active: true, watching_project: project };
		const at = Date.now() - 600_000;
		internals.fileActivityMap.set("src/old.ts", { lastChange: at - 1000, changeCount: 9 });
		internals.fileActivityMap.set("src/last.ts", { lastChange: at, changeCount: 4 });
		internals.fileActivityMap.set("src/older.ts", { lastChange: at - 5000, changeCount: 9 });
		internals.lastActivity = at;
		const seen: { file_path: string }[] = [];
		service.on("takeover-proposal", (proposal) => seen.push(proposal));
		internals.checkForTakeover(service.getConfig());
		expect(seen.map((proposal) => proposal.file_path)).toEqual(["src/last.ts"]);
	});
});
