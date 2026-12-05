/**
 * @vitest-environment node
 *
 * The tracker link channels: what the renderer may send (a tracker of the
 * closed list, a bounded key, a task id, one option), and each channel's
 * answer, a failure worded by its code.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { Project, Task } from "../../../shared/types";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
const store = vi.hoisted(() => ({ projects: [] as Project[], tasks: [] as Task[] }));
const written = vi.hoisted(() => vi.fn(() => true));

vi.mock("electron", () => ({
	app: { getPath: () => "/tmp", getAppPath: () => "/tmp", isPackaged: false, on: vi.fn() },
	ipcMain: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
}));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => store.projects.find((p) => p.id === id),
		getTasks: (id: string) => store.tasks.filter((t) => t.projectId === id),
	},
}));
vi.mock("../task/stack-handlers", () => ({ writeMetadata: written }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../jira-handlers", () => ({
	readConfig: () => ({ instanceUrl: null, apiToken: null }),
	configured: () => false,
	projectDir: () => "",
	runnerEnv: () => ({}),
}));
vi.mock("../azure-devops-handlers", () => ({ readConfig: () => ({}), call: vi.fn() }));
vi.mock("../../project-env-file", () => ({ readProjectEnv: () => ({}) }));

import { TrackerLinkError, type TrackerAdapter } from "../../tracker-links/adapter";
import { JiraCallError } from "../jira-connector";
import {
	defaultAdapters,
	defaultServerLinkDeps,
	defaultTrackerLinkDeps,
	registerTrackerLinkHandlers,
	trackerFailure,
	trackerLinkArgsAllowed,
} from "../tracker-link-handlers";

const allowed = (channel: string, ...args: unknown[]) => trackerLinkArgsAllowed(channel, ["p1", ...args]);

describe("what the renderer may send", () => {
	it("asks for the trackers with the project id alone", () => {
		expect(allowed(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE)).toBe(true);
		expect(allowed(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, "x")).toBe(false);
		expect(trackerLinkArgsAllowed(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, [4])).toBe(false);
	});

	it("reads a ticket of a known tracker by a bounded key", () => {
		const lookup = IPC_CHANNELS.TRACKER_LINKS_LOOKUP;
		expect(allowed(lookup, "jira", "WP-1")).toBe(true);
		expect(allowed(lookup, "linear", "WP-1")).toBe(false);
		expect(allowed(lookup, "jira", "   ")).toBe(false);
		expect(allowed(lookup, "jira", "x".repeat(2049))).toBe(false);
		expect(allowed(lookup, "jira", 12)).toBe(false);
		expect(allowed(lookup, "jira", "WP-1", "more")).toBe(false);
	});

	it("links a task with one known option", () => {
		const link = IPC_CHANNELS.TRACKER_LINKS_LINK;
		expect(allowed(link, "t1", "github", "#4", { comment: true })).toBe(true);
		expect(allowed(link, "t1", "github", "#4", { comment: "yes" })).toBe(false);
		expect(allowed(link, "t1", "github", "#4", { comment: true, url: "x" })).toBe(false);
		expect(allowed(link, "t1", "github", "#4", null)).toBe(false);
		expect(allowed(link, "t1", "github", "#4", [true])).toBe(false);
		expect(allowed(link, "", "github", "#4", { comment: true })).toBe(false);
		expect(allowed(link, "t".repeat(257), "github", "#4", { comment: true })).toBe(false);
		expect(allowed(link, "t1", "github", "#4", { comment: true }, 1)).toBe(false);
	});

	it("unlinks a task from a known tracker", () => {
		const unlink = IPC_CHANNELS.TRACKER_LINKS_UNLINK;
		expect(allowed(unlink, "t1", "gitlab")).toBe(true);
		expect(allowed(unlink, "t1", "svn")).toBe(false);
		expect(allowed(unlink, "t1", "gitlab", "x")).toBe(false);
	});
});

describe("a failure as the screen shows it", () => {
	it("is the link's code, Jira's code, else the words", () => {
		expect(trackerFailure(new TrackerLinkError("TRACKER_INVALID_KEY"))).toBe("TRACKER_INVALID_KEY");
		expect(trackerFailure(new JiraCallError("no", "JIRA_AUTH_FAILED"))).toBe("JIRA_AUTH_FAILED");
		expect(trackerFailure(new JiraCallError("Jira said no", "JIRA_API_ERROR"))).toBe("Jira said no");
		expect(trackerFailure("plain")).toBe("plain");
	});
});

describe("the channels", () => {
	const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;
	const task = { id: "t1", specId: "001-x", title: "X", projectId: "p1", metadata: {} } as Task;
	const adapter: TrackerAdapter = {
		kind: "jira",
		available: () => true,
		lookup: async (_p, key) => {
			if (key === "WP-9") throw new TrackerLinkError("TRACKER_NOT_CONFIGURED");
			return { tracker: "jira", key, url: "https://j/browse/" + key, title: "T" };
		},
		addComment: async () => "5",
		deleteComment: async () => undefined,
	};
	const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);

	beforeEach(() => {
		handlers.clear();
		store.projects = [project];
		store.tasks = [task];
		written.mockClear();
		registerTrackerLinkHandlers({ ...defaultTrackerLinkDeps(), adapters: { jira: adapter } });
	});

	it("answer each call, and a refusal by its code", async () => {
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, "p1")).toEqual({ success: true, data: ["jira"] });
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, "p1", "jira", "wp-1")).toMatchObject({
			success: true,
			data: { key: "WP-1" },
		});
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, "p1", "jira", "WP-9")).toEqual({
			success: false,
			error: "TRACKER_NOT_CONFIGURED",
		});
		const linked = (await invoke(IPC_CHANNELS.TRACKER_LINKS_LINK, "p1", "t1", "jira", "WP-1", { comment: true })) as {
			data: { metadata: Record<string, unknown> };
		};
		expect(linked.data.metadata).toMatchObject({ jiraIdentifier: "WP-1", trackerLinks: { jira: { comment: "5" } } });
		expect(written).toHaveBeenCalledWith(task, project, expect.objectContaining({ jiraIdentifier: "WP-1" }));
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_UNLINK, "p1", "t1", "jira")).toEqual({
			success: false,
			error: "TRACKER_NOT_LINKED",
		});
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_UNLINK, "p2", "t1", "jira")).toEqual({
			success: false,
			error: "TRACKER_TASK_NOT_FOUND",
		});
	});

	it("refuse arguments the renderer may not send before any handler runs", () => {
		expect(() => invoke(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, "p1", "svn", "1")).toThrow(
			"Invalid tracker link arguments",
		);
	});

	it("find a card only in its own project, by default", () => {
		const deps = defaultTrackerLinkDeps();
		expect(deps.find("p1", "t1")).toEqual({ project, task });
		expect(deps.find("p1", "t2")).toBeNull();
		expect(deps.find("p2", "t1")).toBeNull();
		expect(deps.project("p1")).toBe(project);
		expect(deps.language()).toBe("en");
		expect(Object.keys(defaultAdapters())).toEqual(["jira", "azure-devops", "github", "gitlab"]);
	});

	it("send a server project's calls to its server", async () => {
		const serverProject = { id: "s1", name: "Team", path: "/mirror" } as Project;
		const calls: [string, string, unknown][] = [];
		handlers.clear();
		registerTrackerLinkHandlers(defaultTrackerLinkDeps(), {
			fetch: async <T>(pathName: string, method: string, body?: unknown) => {
				calls.push([method, pathName, body]);
				if (pathName.includes("/lookup")) {
					return { ok: true as const, data: { ticket: { key: "WP-2", title: "T", url: "https://j/WP-2" } } as T };
				}
				return { ok: true as const, data: { trackers: ["jira"], links: [] } as T };
			},
			project: (id) => (id === "s1" ? serverProject : undefined),
			card: (taskId) => (taskId === "server:s1:007-x" ? { project: serverProject, cardId: "007-x" } : null),
			reread: async () => ({ success: true, data: { metadata: { jiraIdentifier: "WP-2" } } as Task }),
			language: () => "fr",
		});
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, "s1")).toEqual({ success: true, data: ["jira"] });
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, "s1", "jira", "wp-2")).toMatchObject({
			data: { key: "WP-2" },
		});
		expect(
			await invoke(IPC_CHANNELS.TRACKER_LINKS_LINK, "s1", "server:s1:007-x", "jira", "WP-2", { comment: true }),
		).toEqual({ success: true, data: { metadata: { jiraIdentifier: "WP-2" } } });
		expect(await invoke(IPC_CHANNELS.TRACKER_LINKS_UNLINK, "s1", "server:s1:007-x", "jira")).toMatchObject({
			success: true,
		});
		expect(calls.map(([method, path]) => `${method} ${path}`)).toEqual([
			"GET /api/board/tracker-links?project_id=s1",
			"POST /api/board/tracker-links/jira/lookup?project_id=s1",
			"PUT /api/board/cards/007-x/tracker-links/jira?project_id=s1",
			"DELETE /api/board/cards/007-x/tracker-links/jira?project_id=s1",
		]);
		expect(calls[2][2]).toEqual({ key: "WP-2", comment: true, language: "fr" });
		expect(written).not.toHaveBeenCalled();
	});

	it("reach the server through the signed-in connection, by default", async () => {
		const server = defaultServerLinkDeps();
		expect(await server.fetch("/api/board/tracker-links?project_id=s1", "GET")).toMatchObject({ ok: false });
		expect(server.project("nowhere")).toBeUndefined();
		expect(server.card("t1")).toBeNull();
		expect(server.language()).toBe("en");
		expect(typeof server.reread).toBe("function");
	});
});
