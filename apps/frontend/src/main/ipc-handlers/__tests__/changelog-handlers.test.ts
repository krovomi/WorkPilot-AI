/**
 * The changelog IPC handlers, for a project on this computer and for a
 * server project.
 *
 * Replaced seams: the changelog service (an event emitter recording what it is
 * asked), the project store, the server calls (their own tests:
 * server-changelog.test.ts), the review-card save (changelog-review tests) and
 * the open review card lookup. The path policy is the real one, over real
 * folders: images are real files in a temporary project.
 */

import { EventEmitter } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Project = { id: string; path: string; autoBuildPath: string };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Handler>(),
	projects: [] as Project[],
	tasks: [] as unknown[],
	server: new Map<string, { id: string; remote: true }>(),
	serverCalls: [] as unknown[][],
	sources: { success: true, data: undefined } as Record<string, unknown>,
	openCard: null as null | { worktreePath: string },
	saveFails: false,
	service: null as unknown,
	specs: { success: true, data: [{ id: "spec" }] } as Record<string, unknown>,
	diskFails: null as null | string,
}));

// The disk refuses one file name (a failing drive, a lock), the rest is real.
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const refuse = (file: unknown) => {
		if (state.diskFails && String(file).endsWith(state.diskFails)) {
			throw new Error(`EIO: i/o error, ${state.diskFails}`);
		}
	};
	const guarded = <F extends (file: never, ...rest: never[]) => unknown>(real: F) =>
		((file: never, ...rest: never[]) => {
			refuse(file);
			return (real as unknown as (...args: unknown[]) => unknown)(file, ...rest);
		}) as unknown as F;
	const readFileSync = guarded(fs.readFileSync);
	const writeFileSync = guarded(fs.writeFileSync);
	return { ...fs, default: { ...fs, readFileSync, writeFileSync }, readFileSync, writeFileSync };
});

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
		on: (channel: string, handler: Handler) => {
			state.listeners.set(channel, handler);
		},
	},
}));

vi.mock("../../changelog-service", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	const service = Object.assign(new Emitter(), {
		calls: [] as unknown[][],
		answers: {} as Record<string, unknown>,
	});
	const method =
		(name: string) =>
		(...args: unknown[]) => {
			service.calls.push([name, ...args]);
			const answer = service.answers[name];
			if (answer instanceof Error) throw answer;
			return typeof answer === "function" ? answer(...args) : answer;
		};
	for (const name of [
		"getCompletedTasks",
		"loadTaskSpecs",
		"generateChangelog",
		"saveChangelog",
		"readExistingChangelog",
		"suggestVersion",
		"getTags",
		"suggestVersionFromCommits",
		"getBranches",
		"getCommits",
		"getBranchDiffCommits",
	]) {
		Object.assign(service, { [name]: method(name) });
	}
	state.service = service;
	return { changelogService: service };
});

vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => state.projects.find((p) => p.id === id),
		getProjects: () => state.projects,
		getTasks: () => state.tasks,
	},
}));

vi.mock("../../server-projects", () => ({
	getServerProject: (id: unknown) => (typeof id === "string" ? state.server.get(id) : undefined),
}));

vi.mock("../server-changelog", () => {
	const record =
		(name: string, answer: () => unknown) =>
		async (...args: unknown[]) => {
			state.serverCalls.push([name, ...args]);
			return answer();
		};
	return {
		serverChangelogDoneTasks: record("doneTasks", () => ({ success: true, data: ["server-task"] })),
		saveServerChangelog: record("save", () => ({ success: true, data: { saved: "server" } })),
		serverChangelogSources: record("sources", () => state.sources),
		serverChangelogSpecs: record("specs", () => state.specs),
		serverChangelogCommits: record("commits", () => ({ success: true, data: [] })),
		generateServerChangelog: async (
			project: unknown,
			request: unknown,
			events: {
				progress: (id: string, p: unknown) => void;
				complete: (id: string, r: unknown) => void;
				error: (id: string, e: string) => void;
			},
		) => {
			state.serverCalls.push(["generate", project, request]);
			events.progress("s1", { stage: "generating", progress: 50 });
			events.complete("s1", { success: true });
			events.error("s1", "server refused");
		},
		suggestVersionFromCommitTypes: (commits: unknown[], current?: string) => ({
			version: current ? `${current}+${commits.length}` : "0.1.0",
			reason: "commit types",
		}),
	};
});

vi.mock("../../changelog/changelog-review", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../changelog/changelog-review")>()),
	saveChangelogForReview: async (
		root: string,
		request: unknown,
		save: (root: string, request: unknown) => unknown,
	) => {
		if (state.saveFails) throw new Error("worktree busy");
		return { reviewed: true, saved: save(root, request) };
	},
}));

vi.mock("../../generated-review/review-card", () => ({
	findOpenReviewCard: () => state.openCard,
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerChangelogHandlers } from "../changelog-handlers";

type Service = EventEmitter & { calls: unknown[][]; answers: Record<string, unknown> };

let root: string;
let sent: unknown[][];
let window: unknown;
const service = () => state.service as Service;

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args) as Promise<Record<string, unknown>>;
}

function serviceCalls(name: string): unknown[][] {
	return service().calls.filter(([n]) => n === name).map(([, ...args]) => args);
}

function local(id = "p1"): Project {
	const folder = path.join(root, id);
	mkdirSync(folder, { recursive: true });
	const project = { id, path: folder, autoBuildPath: ".workpilot" };
	state.projects.push(project);
	return project;
}

function remote(id = "s1") {
	const project = { id, remote: true as const };
	state.server.set(id, project);
	return project;
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "changelog-handlers-")));
	state.handlers.clear();
	state.listeners.clear();
	state.projects = [];
	state.tasks = [{ id: "stored-task" }];
	state.server.clear();
	state.serverCalls = [];
	state.sources = { success: true, data: undefined };
	state.openCard = null;
	state.saveFails = false;
	state.specs = { success: true, data: [{ id: "spec" }] };
	state.diskFails = null;
	service().removeAllListeners();
	service().calls = [];
	service().answers = {};
	sent = [];
	window = { webContents: { send: (...args: unknown[]) => sent.push(args) } };
	registerChangelogHandlers(() => window as never);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("service events", () => {
	it("forwards progress, results, errors and rate limits to the window", () => {
		service().emit("generation-progress", "p1", { stage: "loading" });
		service().emit("generation-complete", "p1", { success: true });
		service().emit("generation-error", "p1", "boom");
		service().emit("rate-limit", "p1", { resetAt: 1 });
		expect(sent).toEqual([
			[IPC_CHANNELS.CHANGELOG_GENERATION_PROGRESS, "p1", { stage: "loading" }],
			[IPC_CHANNELS.CHANGELOG_GENERATION_COMPLETE, "p1", { success: true }],
			[IPC_CHANNELS.CHANGELOG_GENERATION_ERROR, "p1", "boom"],
			[IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT, { resetAt: 1 }],
		]);
	});

	it("drops them without a window", () => {
		window = null;
		for (const event of ["generation-progress", "generation-complete", "generation-error", "rate-limit"]) {
			service().emit(event, "p1", {});
		}
		expect(sent).toEqual([]);
	});
});

describe("CHANGELOG_GET_DONE_TASKS", () => {
	it("reads the renderer's tasks, else the stored ones, under the project's specs", async () => {
		const p = local();
		service().answers.getCompletedTasks = (_path: string, tasks: unknown[]) => tasks;
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_DONE_TASKS, "p1", [{ id: "ui" }])).toEqual({
			success: true,
			data: [{ id: "ui" }],
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_DONE_TASKS, "p1")).toEqual({
			success: true,
			data: [{ id: "stored-task" }],
		});
		expect(serviceCalls("getCompletedTasks")[1]).toEqual([
			p.path,
			[{ id: "stored-task" }],
			".workpilot/specs",
		]);
	});

	it("asks the server for a server project, and refuses an unknown one", async () => {
		remote();
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_DONE_TASKS, "s1")).toEqual({
			success: true,
			data: ["server-task"],
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_DONE_TASKS, "nope")).toEqual({
			success: false,
			error: "Project not found",
		});
	});
});

describe("CHANGELOG_GENERATE", () => {
	const generate = (request: unknown) =>
		state.listeners.get(IPC_CHANNELS.CHANGELOG_GENERATE)?.({}, request) as Promise<void>;

	it("loads the chosen tasks' specs, then starts the service", async () => {
		const p = local();
		service().answers.loadTaskSpecs = async () => [{ specId: "001" }];
		const request = { projectId: "p1", sourceMode: "tasks", taskIds: ["001"] };
		await generate(request);
		expect(serviceCalls("loadTaskSpecs")).toEqual([
			[p.path, ["001"], [{ id: "stored-task" }], ".workpilot/specs"],
		]);
		expect(serviceCalls("generateChangelog")).toEqual([["p1", p.path, request, [{ specId: "001" }]]]);
	});

	it("starts without specs from git history or an empty selection", async () => {
		local();
		await generate({ projectId: "p1", sourceMode: "git-history" });
		await generate({ projectId: "p1", sourceMode: "tasks", taskIds: [] });
		expect(serviceCalls("loadTaskSpecs")).toEqual([]);
		expect(serviceCalls("generateChangelog").map((c) => c[3])).toEqual([[], []]);
	});

	it("reports an unknown project, and does nothing without a window", async () => {
		await generate({ projectId: "nope" });
		expect(sent).toEqual([[IPC_CHANNELS.CHANGELOG_GENERATION_ERROR, "nope", "Project not found"]]);
		window = null;
		local();
		await generate({ projectId: "p1" });
		expect(serviceCalls("generateChangelog")).toEqual([]);
	});

	it("runs a server project's generation on the server, its events as the service's", async () => {
		remote();
		await generate({ projectId: "s1" });
		expect(state.serverCalls[0][0]).toBe("generate");
		expect(sent).toEqual([
			[IPC_CHANNELS.CHANGELOG_GENERATION_PROGRESS, "s1", { stage: "generating", progress: 50 }],
			[IPC_CHANNELS.CHANGELOG_GENERATION_COMPLETE, "s1", { success: true }],
			[
				IPC_CHANNELS.CHANGELOG_GENERATION_PROGRESS,
				"s1",
				{ stage: "error", progress: 0, message: "server refused", error: "server refused" },
			],
			[IPC_CHANNELS.CHANGELOG_GENERATION_ERROR, "s1", "server refused"],
		]);
	});
});

describe("saving and reading the changelog", () => {
	it("saves on a review card, never in the project folder", async () => {
		const p = local();
		service().answers.saveChangelog = (target: string) => ({ path: target });
		expect(await call(IPC_CHANNELS.CHANGELOG_SAVE, { projectId: "p1", content: "# 1.0" })).toEqual({
			success: true,
			data: { reviewed: true, saved: { path: p.path } },
		});
		state.saveFails = true;
		expect(await call(IPC_CHANNELS.CHANGELOG_SAVE, { projectId: "p1" })).toEqual({
			success: false,
			error: "worktree busy",
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_SAVE, { projectId: "nope" })).toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("keeps a server project's changelog on the server", async () => {
		const project = remote();
		expect(await call(IPC_CHANNELS.CHANGELOG_SAVE, { projectId: "s1", content: "# 2.0" })).toEqual({
			success: true,
			data: { saved: "server" },
		});
		expect(state.serverCalls).toEqual([["save", project, "# 2.0"]]);
	});

	it("reads the version waiting on an open review card first", async () => {
		const p = local();
		service().answers.readExistingChangelog = (target: string) => ({ exists: true, target });
		expect((await call(IPC_CHANNELS.CHANGELOG_READ_EXISTING, "p1")).data).toEqual({
			exists: true,
			target: p.path,
		});
		state.openCard = { worktreePath: "/worktrees/changelog" };
		expect((await call(IPC_CHANNELS.CHANGELOG_READ_EXISTING, "p1")).data).toMatchObject({
			target: "/worktrees/changelog",
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_READ_EXISTING, "nope")).toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it.each([
		[IPC_CHANNELS.CHANGELOG_READ_EXISTING, "existing", { lastVersion: "1.0.0" }],
		[IPC_CHANNELS.CHANGELOG_GET_BRANCHES, "branches", [{ name: "main" }]],
		[IPC_CHANNELS.CHANGELOG_GET_TAGS, "tags", [{ name: "v1.0.0" }]],
	])("%s reads a server project's sources", async (channel, key, value) => {
		remote();
		state.sources = { success: true, data: { existing: {}, branches: [], tags: [], [key]: value } };
		expect(await call(channel, "s1")).toEqual({ success: true, data: value });
		state.sources = { success: false, error: "server down" };
		expect(await call(channel, "s1")).toEqual({ success: false, error: "server down" });
	});
});

describe("suggesting a version", () => {
	it("compares the suggestion with the changelog's last version", async () => {
		local();
		service().answers.loadTaskSpecs = async () => [];
		for (const [current, suggested, reason] of [
			["1.2.3", "2.0.0", "breaking"],
			["1.2.3", "1.3.0", "feature"],
			["1.2.3", "1.2.4", "patch"],
			[undefined, "0.1.0", "patch"],
		]) {
			service().answers.readExistingChangelog = { lastVersion: current };
			service().answers.suggestVersion = suggested;
			expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "p1", ["001"])).toEqual({
				success: true,
				data: { version: suggested, reason },
			});
		}
	});

	it("reads a server project's version and specs from the server", async () => {
		remote();
		state.sources = { success: true, data: { existing: { lastVersion: "3.0.0" } } };
		service().answers.suggestVersion = (specs: unknown[]) => (specs.length ? "3.1.0" : "x");
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "s1", ["a"])).data).toEqual({
			version: "3.1.0",
			reason: "feature",
		});
		state.serverCalls = [];
		state.sources = { success: false };
		state.specs = { success: false, error: "server down" };
		service().answers.suggestVersion = (specs: unknown[]) => (specs.length ? "x" : "0.0.1");
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "s1", ["a"])).data).toEqual({
			version: "0.0.1",
			reason: "patch",
		});
	});

	it("reports an unknown project and a failed analysis", async () => {
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "nope", [])).toEqual({
			success: false,
			error: "Project not found",
		});
		local();
		service().answers.readExistingChangelog = new Error("unreadable changelog");
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "p1", [])).toEqual({
			success: false,
			error: "unreadable changelog",
		});
	});

	it("suggests from commits with the changelog's version, else the latest tag", async () => {
		const p = local();
		const commits = [{ hash: "a", subject: "feat: x" }];
		service().answers.readExistingChangelog = { lastVersion: "1.0.0" };
		service().answers.suggestVersionFromCommits = async (
			_path: string,
			_commits: unknown,
			current?: string,
		) => ({ version: `${current}-next`, reason: "ai" });
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "p1", commits)).data).toEqual({
			version: "1.0.0-next",
			reason: "ai",
		});
		service().answers.readExistingChangelog = {};
		service().answers.getTags = [{ name: "v2.1.0" }];
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "p1", commits)).data).toEqual({
			version: "2.1.0-next",
			reason: "ai",
		});
		service().answers.getTags = [];
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "p1", commits)).data).toEqual({
			version: "undefined-next",
			reason: "ai",
		});
		expect(serviceCalls("suggestVersionFromCommits")[0]).toEqual([p.path, commits, "1.0.0"]);
	});

	it("never sends a server project's commits to a model on this computer", async () => {
		remote();
		const commits = [{ hash: "a" }, { hash: "b" }];
		state.sources = { success: true, data: { existing: {}, tags: [{ name: "v4.0.0" }] } };
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "s1", commits)).data).toEqual({
			version: "4.0.0+2",
			reason: "commit types",
		});
		state.sources = { success: true, data: { existing: { lastVersion: "5.0.0" }, tags: [] } };
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "s1", commits)).data).toMatchObject({
			version: "5.0.0+2",
		});
		state.sources = { success: false };
		expect((await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "s1", commits)).data).toMatchObject({
			version: "0.1.0",
		});
		expect(serviceCalls("suggestVersionFromCommits")).toEqual([]);
	});

	it("reports an unknown project and a failed commit analysis", async () => {
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "nope", [])).toEqual({
			success: false,
			error: "Project not found",
		});
		local();
		service().answers.readExistingChangelog = { lastVersion: "1.0.0" };
		service().answers.suggestVersionFromCommits = async () => {
			throw new Error("model offline");
		};
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "p1", [])).toEqual({
			success: false,
			error: "model offline",
		});
	});
});

describe("git sources", () => {
	it("lists the branches and tags of a local project", async () => {
		local();
		service().answers.getBranches = [{ name: "main" }];
		service().answers.getTags = [{ name: "v1.0.0" }];
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_BRANCHES, "p1")).toEqual({
			success: true,
			data: [{ name: "main" }],
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_TAGS, "p1")).toEqual({
			success: true,
			data: [{ name: "v1.0.0" }],
		});
		service().answers.getBranches = new Error("not a git repository");
		service().answers.getTags = new Error("not a git repository");
		expect((await call(IPC_CHANNELS.CHANGELOG_GET_BRANCHES, "p1")).error).toBe("not a git repository");
		expect((await call(IPC_CHANNELS.CHANGELOG_GET_TAGS, "p1")).error).toBe("not a git repository");
	});

	it.each([
		[IPC_CHANNELS.CHANGELOG_GET_BRANCHES],
		[IPC_CHANNELS.CHANGELOG_GET_TAGS],
		[IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW],
	])("%s refuses an unknown project", async (channel) => {
		expect(await call(channel, "nope", {}, "git-history")).toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("previews the commits of the history or of a branch diff", async () => {
		const p = local();
		service().answers.getCommits = [{ hash: "h" }];
		service().answers.getBranchDiffCommits = [{ hash: "d" }];
		expect((await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "p1", { count: 5 }, "git-history")).data).toEqual([
			{ hash: "h" },
		]);
		expect(
			(await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "p1", { baseBranch: "main" }, "branch-diff")).data,
		).toEqual([{ hash: "d" }]);
		expect(serviceCalls("getBranchDiffCommits")).toEqual([[p.path, { baseBranch: "main" }]]);
		service().answers.getCommits = new Error("bad range");
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "p1", {}, "git-history")).toEqual({
			success: false,
			error: "bad range",
		});
	});

	it("asks the server for a server project's commits, in a mode it knows", async () => {
		const project = remote();
		await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "s1", { count: 1 }, "branch-diff");
		await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "s1", { count: 1 }, "anything");
		expect(state.serverCalls).toEqual([
			["commits", project, { count: 1 }, "branch-diff"],
			["commits", project, { count: 1 }, "git-history"],
		]);
	});
});

describe("CHANGELOG_SAVE_IMAGE", () => {
	const save = (id: string, data: unknown, name: unknown) =>
		call(IPC_CHANNELS.CHANGELOG_SAVE_IMAGE, id, data, name);
	const png = Buffer.from("png-bytes");

	it("stages an image outside the checkout and answers its future path", async () => {
		const p = local();
		expect(await save("p1", `data:image/png;base64,${png.toString("base64")}`, "shot.PNG")).toEqual({
			success: true,
			data: { relativePath: ".github/assets/shot.PNG", url: ".github/assets/shot.PNG" },
		});
		const staged = path.join(p.path, ".workpilot", "changelog-assets", "shot.PNG");
		expect(readFileSync(staged)).toEqual(png);
		await save("p1", png.toString("base64"), "raw.webp");
		expect(readFileSync(path.join(p.path, ".workpilot", "changelog-assets", "raw.webp"))).toEqual(png);
	});

	it.each([
		["a path", "../../evil.png"],
		["a hidden file", ".x.png"],
		["another type", "notes.html"],
		["no name", 42],
	])("refuses %s", async (_label, name) => {
		local();
		expect(await save("p1", "AAAA", name)).toEqual({ success: false, error: "Invalid image file name" });
	});

	it("has no image for a server project or an unknown one", async () => {
		remote();
		expect(await save("s1", "AAAA", "a.png")).toEqual({
			success: false,
			error: "Not available for a server project",
		});
		expect(await save("nope", "AAAA", "a.png")).toEqual({ success: false, error: "Project not found" });
	});

	it("reports an image it cannot write", async () => {
		const p = local();
		writeFileSync(path.join(p.path, ".workpilot"), "a file where the folder goes");
		expect((await save("p1", "AAAA", "a.png")).success).toBe(false);
		rmSync(path.join(p.path, ".workpilot"));
		expect((await save("p1", 12, "a.png")).success).toBe(false);
	});
});

describe("CHANGELOG_READ_LOCAL_IMAGE", () => {
	const read = (projectPath: unknown, relative: unknown) =>
		call(IPC_CHANNELS.CHANGELOG_READ_LOCAL_IMAGE, projectPath, relative);

	it("reads a staged image, then one committed in the project", async () => {
		const p = local();
		mkdirSync(path.join(p.path, ".workpilot", "changelog-assets"), { recursive: true });
		writeFileSync(path.join(p.path, ".workpilot", "changelog-assets", "new.png"), "staged");
		mkdirSync(path.join(p.path, "docs"), { recursive: true });
		writeFileSync(path.join(p.path, "docs", "old.svg"), "<svg/>");
		expect(await read(p.path, ".github/assets/new.png")).toEqual({
			success: true,
			data: `data:image/png;base64,${Buffer.from("staged").toString("base64")}`,
		});
		expect(await read(p.path, "docs/old.svg")).toEqual({
			success: true,
			data: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
		});
	});

	it("reads nothing outside a known project, or that is not an image", async () => {
		const p = local();
		const outside = path.join(root, "outside.png");
		writeFileSync(outside, "secret");
		writeFileSync(path.join(p.path, "notes.txt"), "text");
		symlinkSync(outside, path.join(p.path, "link.png"));
		const refused = { success: false, error: "Image not found in this project" };
		expect(await read(p.path, "../outside.png")).toEqual(refused);
		expect(await read(p.path, "link.png")).toEqual(refused);
		expect(await read(p.path, "notes.txt")).toEqual(refused);
		expect(await read(p.path, 7)).toEqual(refused);
		expect(await read(root, "outside.png")).toEqual(refused);
		expect(await read(p.path, "missing.png")).toEqual(refused);
	});

	it("refuses a folder named like an image", async () => {
		const p = local();
		mkdirSync(path.join(p.path, "dir.png"));
		expect(await read(p.path, "dir.png")).toEqual({
			success: false,
			error: "Image not found in this project",
		});
	});

	it("reports an image the disk cannot read", async () => {
		const p = local();
		writeFileSync(path.join(p.path, "bad.png"), "bytes");
		state.diskFails = "bad.png";
		expect(await read(p.path, "bad.png")).toEqual({
			success: false,
			error: "EIO: i/o error, bad.png",
		});
	});
});

describe("a failure that is not an Error", () => {
	it("answers each handler's own message", async () => {
		local();
		const refuse = () => {
			throw "refused";
		};
		for (const name of [
			"saveChangelog",
			"readExistingChangelog",
			"getTags",
			"getBranches",
			"getCommits",
			"suggestVersionFromCommits",
		]) {
			service().answers[name] = refuse;
		}
		const save = await call(IPC_CHANNELS.CHANGELOG_SAVE, { projectId: "p1", content: "x" });
		expect(save).toEqual({ success: false, error: "Failed to save changelog" });
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION, "p1", [])).toEqual({
			success: false,
			error: "Failed to suggest version",
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_BRANCHES, "p1")).toEqual({
			success: false,
			error: "Failed to get branches",
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_TAGS, "p1")).toEqual({
			success: false,
			error: "Failed to get tags",
		});
		expect(await call(IPC_CHANNELS.CHANGELOG_GET_COMMITS_PREVIEW, "p1", {}, "git-history")).toEqual({
			success: false,
			error: "Failed to get commits preview",
		});
		service().answers.readExistingChangelog = { lastVersion: "1.0.0" };
		expect(await call(IPC_CHANNELS.CHANGELOG_SUGGEST_VERSION_FROM_COMMITS, "p1", [])).toEqual({
			success: false,
			error: "Failed to suggest version from commits",
		});
	});
});
