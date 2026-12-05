// @vitest-environment node
/**
 * ChangelogService on a real project folder: completed tasks and their spec
 * files, saving and reading CHANGELOG.md, the version rules, and how it hands
 * generation and version suggestions to the backend runners (replaced here by
 * recorders).
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	appPath: "/nowhere/app",
	backendEnv: {} as Record<string, string>,
	generators: [] as Array<{ args: unknown[]; calls: unknown[][]; emitter: unknown }>,
	generateThrows: null as Error | null,
	suggesters: [] as unknown[][],
	suggestion: { version: "1.3.0", reason: "feat" } as { version: string; reason: string } | Error,
	git: [] as unknown[][],
}));

vi.mock("electron", () => ({ app: { getAppPath: () => h.appPath } }));
vi.mock("../../python-detector", () => ({ getValidatedPythonPath: (p: string) => `validated:${p}` }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "/venv/python" }));
vi.mock("../../source-env", () => ({ loadBackendEnv: () => h.backendEnv }));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => [] } }));

vi.mock("../generator", async () => {
	const { EventEmitter: Emitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		ChangelogGenerator: class extends Emitter {
			constructor(...args: unknown[]) {
				super();
				const record = { args, calls: [] as unknown[][], emitter: this };
				h.generators.push(record);
				this.generate = (...call: unknown[]) => {
					if (h.generateThrows) throw h.generateThrows;
					record.calls.push(call);
				};
			}
			generate: (...call: unknown[]) => void;
			cancel = (projectId: string) => projectId === "p1";
		},
	};
});

vi.mock("../version-suggester", () => ({
	VersionSuggester: class {
		constructor(...args: unknown[]) {
			h.suggesters.push(args);
		}
		suggestVersionBump() {
			return h.suggestion instanceof Error ? Promise.reject(h.suggestion) : Promise.resolve(h.suggestion);
		}
	},
}));

vi.mock("../git-integration", () => {
	const record =
		(name: string, answer: unknown) =>
		(...args: unknown[]) => {
			h.git.push([name, ...args]);
			return answer;
		};
	return {
		getBranches: record("getBranches", [{ name: "main" }]),
		getTags: record("getTags", [{ name: "v1" }]),
		getCurrentBranch: record("getCurrentBranch", "dev"),
		getDefaultBranch: record("getDefaultBranch", "main"),
		getCommits: record("getCommits", []),
		getBranchDiffCommits: record("getBranchDiffCommits", []),
	};
});

import type { Task } from "../../../shared/types";
import { ChangelogService } from "../changelog-service";

let root: string;
let backend: string;
let service: ChangelogService;

function makeBackend(dir: string) {
	mkdirSync(path.join(dir, "runners"), { recursive: true });
	writeFileSync(path.join(dir, "runners", "spec_runner.py"), "");
}

function task(id: string, extra: Partial<Task> = {}): Task {
	return {
		id,
		specId: `spec-${id}`,
		title: `Task ${id}`,
		description: "",
		status: "done",
		updatedAt: new Date("2026-11-01T10:00:00Z"),
		...extra,
	} as Task;
}

function specDir(id: string, base = ".workpilot/specs") {
	const dir = path.join(root, base, `spec-${id}`);
	mkdirSync(dir, { recursive: true });
	return dir;
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "changelog-service-")));
	backend = path.join(root, "backend");
	makeBackend(backend);
	h.appPath = path.join(root, "nowhere", "app");
	h.backendEnv = {};
	h.generators = [];
	h.generateThrows = null;
	h.suggesters = [];
	h.suggestion = { version: "1.3.0", reason: "feat" };
	h.git = [];
	vi.stubEnv("DEBUG", "");
	service = new ChangelogService();
	service.configure(undefined, backend);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("completed tasks", () => {
	it("lists done, unarchived tasks newest first, with whether their spec exists", () => {
		writeFileSync(path.join(specDir("a"), "spec.md"), "# A");
		specDir("b");
		const tasks = [
			task("a"),
			task("b", { updatedAt: new Date("2026-11-03T10:00:00Z") }),
			task("c", { status: "in_progress" } as never),
			task("d", { metadata: { archivedAt: "2026-11-02" } } as never),
		];
		expect(service.getCompletedTasks(root, tasks).map((t) => [t.id, t.hasSpecs])).toEqual([
			["b", false],
			["a", true],
		]);
	});

	it("reads each task's spec, requirements, QA report and plan, from a custom specs folder too", async () => {
		const dir = specDir("a", "custom/specs");
		writeFileSync(path.join(dir, "spec.md"), "# A");
		writeFileSync(path.join(dir, "requirements.json"), '{"goal":"x"}');
		writeFileSync(path.join(dir, "qa_report.md"), "ok");
		writeFileSync(path.join(dir, "implementation_plan.json"), '{"workflow_type":"feature"}');
		const specs = await service.loadTaskSpecs(root, ["a", "ghost"], [task("a")], "custom/specs");
		expect(specs).toEqual([
			{
				taskId: "a",
				specId: "spec-a",
				spec: "# A",
				requirements: { goal: "x" },
				qaReport: "ok",
				implementationPlan: { workflow_type: "feature" },
			},
		]);
	});

	it("keeps what it read and reports an unreadable file, with debug logs on", async () => {
		vi.stubEnv("DEBUG", "1");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const dir = specDir("a");
		writeFileSync(path.join(dir, "spec.md"), "# A");
		writeFileSync(path.join(dir, "requirements.json"), "{ broken");
		const [spec] = await service.loadTaskSpecs(root, ["a", "ghost"], [task("a")]);
		expect(spec.spec).toBe("# A");
		expect(spec.error).toMatch(/JSON/);
		expect(warn).toHaveBeenCalledWith("[ChangelogService]", "Task not found:", "ghost");
	});
});

describe("saving and reading CHANGELOG.md", () => {
	it("writes, prepends and appends inside the project", () => {
		expect(service.saveChangelog(root, { content: "v1", mode: "overwrite" } as never)).toEqual({
			filePath: path.join(root, "CHANGELOG.md"),
			bytesWritten: 2,
		});
		service.saveChangelog(root, { content: "v2", mode: "prepend" } as never);
		service.saveChangelog(root, { content: "v0", mode: "append" } as never);
		expect(readFileSync(path.join(root, "CHANGELOG.md"), "utf-8")).toBe("v2\n\nv1\n\nv0");

		mkdirSync(path.join(root, "docs"));
		service.saveChangelog(root, { content: "notes", mode: "append", filePath: "docs/NOTES.md" } as never);
		expect(readFileSync(path.join(root, "docs", "NOTES.md"), "utf-8")).toBe("notes");
	});

	it("refuses a file outside the project", () => {
		expect(() => service.saveChangelog(root, { content: "x", mode: "overwrite", filePath: "../evil.md" } as never)).toThrow(
			"The changelog file must be inside the project",
		);
	});

	it("reads the existing changelog's last version", () => {
		expect(service.readExistingChangelog(root)).toEqual({ exists: false });
		writeFileSync(path.join(root, "CHANGELOG.md"), "## [2.0.1] - x");
		expect(service.readExistingChangelog(root)).toMatchObject({ exists: true, lastVersion: "2.0.1" });
	});
});

describe("suggestVersion (rules)", () => {
	it.each([
		[undefined, [], "1.0.0"],
		["1.2", [], "1.0.0"],
		["a.b.c", [], "1.0.0"],
		["1.2.3", [{ spec: "BREAKING CHANGE: api" }], "2.0.0"],
		["1.2.3", [{ spec: "breaking: drop node 18" }], "2.0.0"],
		["1.2.3", [{ implementationPlan: { workflow_type: "new_feature" } }], "1.3.0"],
		["1.2.3", [{ spec: "## Added\n- x" }], "1.3.0"],
		["1.2.3", [{ spec: "A new feature" }], "1.3.0"],
		["1.2.3", [{ spec: "fix typo" }, {}], "1.2.4"],
	])("from %s with %j suggests %s", (current, specs, next) => {
		expect(service.suggestVersion(specs as never, current)).toBe(next);
	});
});

describe("suggestVersionFromCommits", () => {
	it("starts at 1.0.0 and resets an invalid version", async () => {
		expect(await service.suggestVersionFromCommits(root, [])).toEqual({ version: "1.0.0", reason: "Initial version" });
		expect(await service.suggestVersionFromCommits(root, [], "one")).toEqual({
			version: "1.0.0",
			reason: "Invalid current version, resetting to 1.0.0",
		});
	});

	it("asks the backend's suggester once, with the Python and backend in use", async () => {
		service.configure("/usr/bin/python3");
		expect(await service.suggestVersionFromCommits(root, [], "1.2.3")).toEqual({ version: "1.3.0", reason: "feat" });
		await service.suggestVersionFromCommits(root, [], "1.2.3");
		expect(h.suggesters).toEqual([["validated:/usr/bin/python3", backend, false]]);
	});

	it("falls back to a patch bump when the suggester fails", async () => {
		h.suggestion = new Error("model down");
		expect(await service.suggestVersionFromCommits(root, [], "1.2.3")).toEqual({
			version: "1.2.4",
			reason: "Patch version bump (AI analysis failed)",
		});
	});
});

describe("generation", () => {
	it("creates the generator once, forwards its events, and cancels through it", () => {
		const events: unknown[][] = [];
		for (const name of ["generation-complete", "generation-progress", "generation-error", "rate-limit"]) {
			service.on(name, (...args: unknown[]) => events.push([name, ...args]));
		}
		const request = { version: "1.0.0" } as never;
		service.generateChangelog("p1", root, request, []);
		service.generateChangelog("p2", root, request);
		expect(h.generators).toHaveLength(1);
		expect(h.generators[0].args).toEqual(["/venv/python", backend, false]);
		expect(h.generators[0].calls).toEqual([
			["p1", root, request, []],
			["p2", root, request, undefined],
		]);

		const generator = h.generators[0].emitter as EventEmitter;
		generator.emit("generation-complete", "p1", { ok: true });
		generator.emit("generation-progress", "p1", { stage: "x" });
		generator.emit("generation-error", "p1", "boom");
		generator.emit("rate-limit", "p1", { resetTime: "5pm" });
		expect(events.map(([name]) => name)).toEqual([
			"generation-complete",
			"generation-progress",
			"generation-error",
			"rate-limit",
		]);
		expect(service.cancelGeneration("p1")).toBe(true);
		expect(service.cancelGeneration("p9")).toBe(false);
	});

	it("has nothing to cancel before a first generation", () => {
		expect(service.cancelGeneration("p1")).toBe(false);
	});

	it("reports a missing backend as a generation error", () => {
		const bare = new ChangelogService();
		const errors: unknown[][] = [];
		bare.on("generation-error", (...args: unknown[]) => errors.push(args));
		vi.spyOn(process, "cwd").mockReturnValue(path.join(root, "elsewhere"));
		bare.generateChangelog("p1", root, {} as never);
		expect(errors).toEqual([["p1", "Auto-build source path not found"]]);
	});

	it("reports a generator that throws something else than an error", () => {
		h.generateThrows = "odd" as unknown as Error;
		const errors: unknown[][] = [];
		service.on("generation-error", (...args: unknown[]) => errors.push(args));
		service.generateChangelog("p1", root, {} as never);
		expect(errors).toEqual([["p1", "Failed to initialize generator"]]);
	});

	it("finds the backend next to the app when none is configured", () => {
		const nextToApp = path.join(root, "nowhere", "backend");
		makeBackend(nextToApp);
		const fresh = new ChangelogService();
		fresh.generateChangelog("p1", root, {} as never);
		expect(h.generators[0].args[1]).toBe(nextToApp);
	});
});

describe("git data", () => {
	it("passes the debug setting of the backend's .env to the git readers", () => {
		h.backendEnv = { DEBUG: "true" };
		service.getBranches(root);
		service.getTags(root);
		service.getCommits(root, { type: "recent" } as never);
		service.getBranchDiffCommits(root, { baseBranch: "main", compareBranch: "dev" } as never);
		expect(service.getCurrentBranch(root)).toBe("dev");
		expect(service.getDefaultBranch(root)).toBe("main");
		expect(h.git.map((call) => [call[0], call.at(-1)])).toEqual([
			["getBranches", true],
			["getTags", true],
			["getCommits", true],
			["getBranchDiffCommits", true],
			["getCurrentBranch", root],
			["getDefaultBranch", root],
		]);
	});
});
