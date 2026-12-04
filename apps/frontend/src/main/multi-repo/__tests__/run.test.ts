/**
 * A multi-repo run against a fake app: the manifest on a real tmp dir, the
 * runner steps, projects and Kanban tasks faked.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, TaskEngine } from "../../../shared/types";
import { writeEngine } from "../engine";
import {
	createOrchestration,
	MANIFEST_FILE,
	orchestrationDir,
	type RawManifest,
	readManifest,
	writeManifest,
} from "../manifest";
import {
	type MultiRepoHost,
	MultiRepoRun,
	parseRunnerEvents,
	repoTaskTitle,
	type RunnerEvent,
	type TaskSnapshot,
} from "../run";

let root: string;
let dir: string;
/** The manifest as the orchestration was created. */
let initial: RawManifest;

function hostProject(): Project {
	return {
		id: "host",
		name: "host",
		path: root,
		autoBuildPath: ".workpilot",
		settings: {} as Project["settings"],
		createdAt: new Date(),
		updatedAt: new Date(),
	};
}

type Hook = "analyze" | "brief" | "check" | "create" | "start" | "snapshot" | "workspace";

class FakeHost implements MultiRepoHost {
	pollMs = 1_000_000;
	/** Runs inside the named call, before it answers: a stop or a change on disk at that moment. */
	readonly hooks: Partial<Record<Hook, () => void>> = {};
	stepThrows = false;
	projectOk = true;
	briefOk = true;
	createOk = true;
	checkOk = true;
	/** The board keeps calling a listener after its unsubscribe. */
	keepListeners = false;
	readonly steps: string[][] = [];
	readonly created: Array<{ projectId: string; title: string; description: string }> = [];
	readonly engines: Array<TaskEngine | null> = [];
	readonly started: string[] = [];
	readonly stopped: string[] = [];
	readonly published: Array<{ status: string; running: boolean }> = [];
	readonly tasks = new Map<string, TaskSnapshot>();
	order = ["lib", "app"];
	analyzeOk = true;
	analyzeEvents: RunnerEvent[] = [];
	startOk = true;
	private listeners = new Set<
		(taskId: string, projectId: string | undefined, s: TaskSnapshot) => void
	>();

	async runStep(args: readonly string[]) {
		this.steps.push([...args]);
		if (this.stepThrows) throw new Error("runner crashed");
		this.hooks[args[0] as Hook]?.();
		if (args[0] === "analyze") {
			if (!this.analyzeOk) return { ok: false, events: this.analyzeEvents };
			const m = readManifest(dir) as RawManifest;
			m.execution_order = [...this.order];
			m.dependency_graph = {
				repos: [...this.order],
				dependencies: [
					{ source_repo: "app", target_repo: "lib", dependency_type: "package", details: "lib" },
				],
			};
			writeManifest(dir, m);
			return { ok: true, events: [{ event: "graph" }] };
		}
		if (args[0] === "brief") {
			const repo = args[args.indexOf("--repo") + 1];
			return { ok: this.briefOk, events: [{ event: "brief", repo, description: `brief of ${repo}` }] };
		}
		return { ok: this.checkOk, events: [{ event: "breaking_changes", changes: [] }] };
	}

	ensureProject(repoPath: string) {
		return this.projectOk ? { id: `p-${path.basename(repoPath)}` } : null;
	}

	async createTask(
		projectId: string,
		title: string,
		description: string,
		engine: TaskEngine | null,
	) {
		this.hooks.create?.();
		if (!this.createOk) return null;
		this.created.push({ projectId, title, description });
		this.engines.push(engine);
		const id = `00${this.created.length}-task`;
		this.tasks.set(id, { status: "backlog" });
		return id;
	}

	async startTask(taskId: string) {
		this.started.push(taskId);
		if (this.startOk) this.tasks.set(taskId, { status: "in_progress" });
		this.hooks.start?.();
		return this.startOk;
	}

	stopTask(taskId: string) {
		this.stopped.push(taskId);
	}

	taskSnapshot(_projectId: string, taskId: string) {
		this.hooks.snapshot?.();
		return this.tasks.get(taskId) ?? null;
	}

	taskWorkspace(_projectId: string, taskId: string) {
		this.hooks.workspace?.();
		return {
			worktreePath: `/wt/${taskId}`,
			branchName: `workpilot/${taskId}`,
			baseBranch: "main",
			prUrl: "",
		};
	}

	onTaskStatus(listener: (taskId: string, projectId: string | undefined, s: TaskSnapshot) => void) {
		this.listeners.add(listener);
		return () => {
			if (!this.keepListeners) this.listeners.delete(listener);
		};
	}

	publish(manifest: RawManifest, running: boolean) {
		this.published.push({ status: manifest.status, running });
	}

	/** The board moved task `taskId`. */
	move(taskId: string, snapshot: TaskSnapshot) {
		this.tasks.set(taskId, snapshot);
		for (const listener of [...this.listeners]) listener(taskId, undefined, snapshot);
	}
}

const PASSED: TaskSnapshot = { status: "human_review", reviewReason: "completed" };

function manifest(): RawManifest {
	return readManifest(dir) as RawManifest;
}

/** The orchestration's folder lost its manifest (deleted from the disk). */
function dropManifest(): void {
	rmSync(path.join(dir, MANIFEST_FILE), { force: true });
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "multi-repo-run-"));
	const project = hostProject();
	const id = createOrchestration(
		project,
		[
			{ name: "app", path: "/repos/app", projectId: "p-app" },
			{ name: "lib", path: "/repos/lib", projectId: "p-lib" },
		],
		"Rename the client\n\nDetails here",
	);
	dir = orchestrationDir(project, id) as string;
	initial = manifest();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("MultiRepoRun", () => {
	it("runs one card per repo, providers first, each after the previous passed QA", async () => {
		const host = new FakeHost();
		const run = new MultiRepoRun(dir, host);
		const done = run.run();

		await vi.waitFor(() => expect(host.started).toEqual(["001-task"]));
		expect(host.created[0]).toEqual({
			projectId: "p-lib",
			title: "lib: Rename the client",
			description: "brief of lib",
		});
		expect(manifest().status).toBe("executing");
		expect(manifest().repos.find((r) => r.repo === "lib")?.status).toBe("coding");

		host.move("001-task", { status: "ai_review" });
		expect(manifest().repos.find((r) => r.repo === "lib")?.status).toBe("qa");

		host.move("001-task", PASSED);
		await vi.waitFor(() => expect(host.started).toEqual(["001-task", "002-task"]));
		const lib = manifest().repos.find((r) => r.repo === "lib");
		expect(lib).toMatchObject({
			status: "completed",
			progress: 100,
			task_id: "001-task",
			worktree_path: "/wt/001-task",
			branch_name: "workpilot/001-task",
			base_branch: "main",
		});
		// The check ran after lib, before app's brief.
		expect(host.steps.map((s) => s[0])).toEqual(["analyze", "brief", "check", "brief"]);

		host.move("002-task", { status: "done" });
		await done;
		expect(manifest().status).toBe("completed");
		expect(run.running).toBe(false);
		expect(host.published.at(-1)).toEqual({ status: "completed", running: false });
	});

	it("gives every repository's card the orchestration's engine, or none", async () => {
		const trio = { provider: "ollama", model: "qwen3-coder:30b", effort: "medium" } as const;
		const engine: TaskEngine = { spec: trio, planning: trio, coding: trio, qa: trio };
		writeEngine(dir, engine);
		const host = new FakeHost();
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));
		host.move("001-task", PASSED);
		await vi.waitFor(() => expect(host.started).toHaveLength(2));
		host.move("002-task", { status: "done" });
		await done;
		expect(host.engines).toEqual([engine, engine]);
	});

	it("waits on a card that needs a person, then goes on", async () => {
		const host = new FakeHost();
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));

		host.move("001-task", { status: "human_review", reviewReason: "qa_rejected" });
		expect(manifest()).toMatchObject({
			status: "executing",
			status_message: "status.waitingOnRepo",
			status_repo: "lib",
		});
		expect(host.created).toHaveLength(1);

		host.move("001-task", PASSED);
		await vi.waitFor(() => expect(host.created).toHaveLength(2));
		expect(manifest().status_message).toBe("");
		host.move("002-task", PASSED);
		await done;
		expect(manifest().status).toBe("completed");
	});

	it("stops the running card and stays resumable", async () => {
		const host = new FakeHost();
		const run = new MultiRepoRun(dir, host);
		const done = run.run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));

		run.stop();
		await done;
		expect(host.stopped).toEqual(["001-task"]);
		expect(manifest().status).toBe("stopped");
		expect(host.created).toHaveLength(1);
		expect(host.published.at(-1)?.running).toBe(false);
	});

	it("resumes where it was: done repos skipped, existing cards reused", async () => {
		const m = manifest();
		m.execution_order = ["lib", "app"];
		Object.assign(m.repos.find((r) => r.repo === "lib") as object, {
			status: "completed",
			task_id: "001-task",
			project_id: "p-lib",
		});
		Object.assign(m.repos.find((r) => r.repo === "app") as object, {
			status: "pending",
			task_id: "002-task",
			project_id: "p-app",
		});
		m.status = "stopped";
		writeManifest(dir, m);

		const host = new FakeHost();
		host.tasks.set("002-task", { status: "human_review", reviewReason: "stopped" });
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toEqual(["002-task"]));
		expect(host.created).toEqual([]);

		host.move("002-task", PASSED);
		await done;
		expect(manifest().status).toBe("completed");
	});

	it("fails on a dependency cycle, before any card", async () => {
		const host = new FakeHost();
		host.analyzeOk = false;
		host.analyzeEvents = [{ event: "error", code: "cycle" }];
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({
			status: "failed",
			status_message: "errors.circularDependency",
		});
		expect(host.created).toEqual([]);
	});

	it("fails on a card that cannot start, naming the repo", async () => {
		const host = new FakeHost();
		host.startOk = false;
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({
			status: "failed",
			status_message: "errors.taskStartFailed",
			status_repo: "lib",
		});
	});

	it("fails when the card it waits on is deleted", async () => {
		const host = new FakeHost();
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));
		host.tasks.delete("001-task");
		// What the board answers for a card that is gone.
		host.move("001-task", null as unknown as TaskSnapshot);
		await done;
		expect(manifest()).toMatchObject({
			status: "failed",
			status_message: "errors.taskMissing",
			status_repo: "lib",
		});
	});
});

describe("MultiRepoRun, when the world changes under it", () => {
	it("fails on an unexpected error, and stops only once", async () => {
		const host = new FakeHost();
		host.stepThrows = true;
		const run = new MultiRepoRun(dir, host);
		await run.run();
		expect(manifest()).toMatchObject({ status: "failed", status_message: "errors.unexpected" });
		expect(console.error).toHaveBeenCalledWith("[MultiRepo] Run failed:", expect.any(Error));

		run.stop();
		run.stop();
		expect(host.published.filter((p) => p.status === "stopped")).toHaveLength(1);
	});

	it("does nothing without a manifest, and stops without one", async () => {
		dropManifest();
		const host = new FakeHost();
		const run = new MultiRepoRun(dir, host);
		await run.run();
		run.stop();
		expect(host.steps).toEqual([]);
		expect(host.published).toEqual([]);
	});

	it("names the analysis failure that is not a cycle", async () => {
		const host = new FakeHost();
		host.analyzeOk = false;
		await new MultiRepoRun(dir, host).run();
		expect(manifest().status_message).toBe("errors.analysisFailed");
	});

	it("leaves no failure behind when the manifest disappears during the analysis", async () => {
		const host = new FakeHost();
		host.analyzeOk = false;
		host.hooks.analyze = dropManifest;
		await new MultiRepoRun(dir, host).run();
		expect(readManifest(dir)).toBeNull();
		expect(host.published.at(-1)).toEqual({ status: "analyzing", running: true });
	});

	it("ends quietly when the manifest disappears after the analysis, or at the very end", async () => {
		let host = new FakeHost();
		host.hooks.analyze = () => {
			host.hooks.analyze = undefined;
			queueMicrotask(dropManifest);
		};
		await new MultiRepoRun(dir, host).run();
		expect(host.created).toEqual([]);

		host = new FakeHost();
		writeManifest(dir, initial);
		host.order = ["lib"];
		host.hooks.check = dropManifest;
		host.hooks.start = () => host.tasks.set("001-task", PASSED);
		await new MultiRepoRun(dir, host).run();
		expect(readManifest(dir)).toBeNull();
	});

	it.each([
		["the analysis", "analyze"],
		["a brief", "brief"],
		["the card's creation", "create"],
		["the breaking-change check", "check"],
		["reading the finished card's worktree", "workspace"],
	] as const)("stops cleanly during %s", async (_, hook) => {
		const host = new FakeHost();
		const run = new MultiRepoRun(dir, host);
		host.hooks[hook] = () => run.stop();
		host.hooks.start = () => host.tasks.set("001-task", PASSED);
		await run.run();
		expect(manifest().status).toBe("stopped");
		expect(host.published.at(-1)?.running).toBe(false);
	});

	it("stops before following a card it just started, and records no failure once stopped", async () => {
		let host = new FakeHost();
		let run = new MultiRepoRun(dir, host);
		host.hooks.start = () => run.stop();
		await run.run();
		expect(manifest().status).toBe("stopped");
		expect(host.stopped).toEqual([]);

		writeManifest(dir, initial);
		host = new FakeHost();
		run = new MultiRepoRun(dir, host);
		host.startOk = false;
		host.hooks.start = () => run.stop();
		await run.run();
		expect(manifest().status).toBe("stopped");
	});

	it.each([
		["a repository it cannot open as a project", (h: FakeHost): void => {
			h.projectOk = false;
		}, "errors.projectUnavailable"],
		["a brief the runner did not write", (h: FakeHost): void => {
			h.briefOk = false;
		}, "errors.briefFailed"],
		["a card it could not create", (h: FakeHost): void => {
			h.createOk = false;
		}, "errors.taskCreateFailed"],
	] as const)("fails on %s, naming the repo", async (_, arrange, key) => {
		const host = new FakeHost();
		arrange(host);
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({ status: "failed", status_message: key, status_repo: "lib" });
	});

	it("fails on a repository the analysis ordered but the manifest does not list", async () => {
		const host = new FakeHost();
		host.order = ["ghost"];
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({ status: "failed", status_message: "errors.unexpected", status_repo: "ghost" });
	});

	it("fails on a resumed card that is gone, or that will not start again", async () => {
		const resume = (taskId: string) => {
			const m = manifest();
			m.execution_order = ["lib"];
			Object.assign(m.repos.find((r) => r.repo === "lib") as object, { status: "pending", task_id: taskId, project_id: "p-lib" });
			writeManifest(dir, m);
		};
		let host = new FakeHost();
		host.order = ["lib"];
		host.hooks.analyze = () => resume("001-task");
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({ status_message: "errors.taskMissing", status_repo: "lib" });

		host = new FakeHost();
		host.order = ["lib"];
		host.startOk = false;
		host.tasks.set("001-task", { status: "backlog" });
		host.hooks.analyze = () => resume("001-task");
		await new MultiRepoRun(dir, host).run();
		expect(manifest()).toMatchObject({ status_message: "errors.taskStartFailed", status_repo: "lib" });
	});

	it("ends when the manifest disappears around the new card", async () => {
		let host = new FakeHost();
		host.hooks.create = dropManifest;
		await new MultiRepoRun(dir, host).run();
		expect(host.started).toEqual([]);

		host = new FakeHost();
		writeManifest(dir, initial);
		host.hooks.start = dropManifest;
		await new MultiRepoRun(dir, host).run();
		expect(readManifest(dir)).toBeNull();

		host = new FakeHost();
		writeManifest(dir, initial);
		host.hooks.start = () => host.tasks.set("001-task", PASSED);
		host.hooks.snapshot = dropManifest;
		await new MultiRepoRun(dir, host).run();
		expect(host.steps.map((s) => s[0])).toEqual(["analyze", "brief"]);
	});

	it("reads a card that moved without a notice on its next poll, and records each status once", async () => {
		const host = new FakeHost();
		host.pollMs = 5;
		host.order = ["lib"];
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));
		const writes = host.published.length;
		host.move("001-task", { status: "in_progress" });
		expect(host.published).toHaveLength(writes);

		host.tasks.set("001-task", PASSED);
		await done;
		expect(manifest().status).toBe("completed");
	});

	it("ignores a notice after the wait ended, and a status it can no longer record", async () => {
		const host = new FakeHost();
		host.keepListeners = true;
		host.order = ["lib"];
		const done = new MultiRepoRun(dir, host).run();
		await vi.waitFor(() => expect(host.started).toHaveLength(1));
		const saved = manifest();
		dropManifest();
		host.move("001-task", { status: "ai_review" });
		expect(readManifest(dir)).toBeNull();
		writeManifest(dir, saved);

		host.move("001-task", PASSED);
		await done;
		host.move("001-task", { status: "in_progress" });
		expect(manifest().status).toBe("completed");
	});

	it("goes on after a failed breaking-change check, with a warning", async () => {
		const host = new FakeHost();
		host.checkOk = false;
		host.order = ["lib"];
		host.hooks.start = () => host.tasks.set("001-task", PASSED);
		await new MultiRepoRun(dir, host).run();
		expect(manifest().status).toBe("completed");
		expect(console.warn).toHaveBeenCalledWith("[MultiRepo] Breaking-change check failed after lib");
	});
});

describe("repoTaskTitle", () => {
	it("names the repo, then the first line of the change, bounded", () => {
		expect(repoTaskTitle("api", "\n  Add auth \nmore")).toBe("api: Add auth");
		const long = repoTaskTitle("api", "x".repeat(300));
		expect(long).toHaveLength(120);
		expect(long.endsWith("…")).toBe(true);
	});
});

describe("parseRunnerEvents", () => {
	it("keeps the prefixed JSON lines that carry an event", () => {
		const out = [
			"noise",
			'[MULTI_REPO] {"event": "graph", "execution_order": ["a"]}',
			"[MULTI_REPO] not json",
			'[MULTI_REPO] {"no_event": 1}',
			'[MULTI_REPO] {"event": "brief", "description": "d"}\r',
		].join("\n");
		expect(parseRunnerEvents(out).map((e) => e.event)).toEqual(["graph", "brief"]);
	});
});
