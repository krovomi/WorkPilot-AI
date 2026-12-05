/**
 * @vitest-environment node
 *
 * Linking a card to a ticket, whatever the tracker: the ticket is read
 * first, one comment names the card on it, and unlinking removes both.
 * The adapter here is a tracker kept in memory.
 */
import { describe, expect, it, vi } from "vitest";
import type { TrackerTicket } from "../../../shared/tracker-links";
import type { Project, Task, TaskMetadata } from "../../../shared/types";
import { type TrackerAdapter, TrackerLinkError } from "../adapter";
import {
	availableTrackers,
	commentText,
	linkTicket,
	lookupTicket,
	type TrackerLinkDeps,
	unlinkTicket,
} from "../service";

const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;

function memoryTracker(kind: TrackerAdapter["kind"] = "jira") {
	const tickets = new Map<string, TrackerTicket>([
		["WP-1", { tracker: kind, key: "WP-1", url: "https://jira/browse/WP-1", title: "First", state: "To Do" }],
		["WP-2", { tracker: kind, key: "WP-2", url: "https://jira/browse/WP-2", title: "Second" }],
	]);
	const comments = new Map<string, { key: string; text: string }>();
	let next = 10;
	const adapter: TrackerAdapter & { failComment?: boolean; failDelete?: boolean } = {
		kind,
		available: () => true,
		lookup: vi.fn(async (_project: Project, key: string) => {
			const ticket = tickets.get(key);
			if (!ticket) throw new Error("JIRA_ISSUE_NOT_FOUND");
			return ticket;
		}),
		addComment: vi.fn(async (_project: Project, key: string, text: string) => {
			if (adapter.failComment) throw new Error("no comment");
			const id = String(next++);
			comments.set(id, { key, text });
			return id;
		}),
		deleteComment: vi.fn(async (_project: Project, _key: string, id: string) => {
			if (adapter.failDelete) throw new Error("no delete");
			comments.delete(id);
		}),
	};
	return { adapter, comments };
}

function world(metadata: TaskMetadata | undefined = {}, adapter?: TrackerAdapter) {
	const task = { id: "t1", specId: "042-checkout", title: "Fix the\n checkout", projectId: "p1", metadata } as Task;
	const written: Record<string, unknown>[] = [];
	const deps: TrackerLinkDeps = {
		adapters: adapter ? { [adapter.kind]: adapter } : {},
		project: (id) => (id === "p1" ? project : undefined),
		find: (projectId, taskId) => (projectId === "p1" && taskId === "t1" ? { project, task } : null),
		writeMetadata: (_task, _project, patch) => {
			written.push(patch);
			return true;
		},
		language: () => "fr",
		now: () => new Date("2026-12-05T19:00:00.000Z"),
		failure: (error) => (error instanceof TrackerLinkError ? error.code : String((error as Error).message)),
	};
	return { task, deps, written };
}

const code = async (promise: Promise<unknown>) => {
	try {
		await promise;
	} catch (error) {
		return error instanceof TrackerLinkError ? error.code : (error as Error).message;
	}
	return "resolved";
};

describe("the comment that names the card", () => {
	it("is written in the app's language, on one line, bounded", () => {
		expect(commentText("fr", { title: "Fix\n  it", taskId: "042-x", project: "Shop", key: "WP-1" })).toBe(
			"Ce ticket est lié à la tâche WorkPilot « Fix it » (042-x) du projet Shop. Pour la retrouver, cherchez WP-1 sur le tableau de WorkPilot.",
		);
		const en = commentText("en", { title: "t".repeat(400), taskId: "1", project: "P", key: "#4" });
		expect(en).toContain("“" + "t".repeat(300) + "”");
		expect(en).toContain("search for #4");
	});
});

describe("the trackers a project can link to", () => {
	it("are those whose adapter says the project has them", () => {
		const { adapter } = memoryTracker();
		const off: TrackerAdapter = { ...memoryTracker("github").adapter, available: () => false };
		const broken: TrackerAdapter = {
			...memoryTracker("gitlab").adapter,
			available: () => {
				throw new Error("unreadable settings");
			},
		};
		const { deps } = world();
		deps.adapters = { jira: adapter, github: off, gitlab: broken };
		expect(availableTrackers("p1", deps)).toEqual(["jira"]);
		expect(availableTrackers("gone", deps)).toEqual([]);
	});
});

describe("reading a ticket before linking", () => {
	it("reads the key in the tracker's form", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({}, adapter);
		expect((await lookupTicket("p1", "jira", " wp-2 ", deps)).title).toBe("Second");
	});

	it("refuses a key, a tracker or a project it cannot use", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({}, adapter);
		expect(await code(lookupTicket("p1", "jira", "nope", deps))).toBe("TRACKER_INVALID_KEY");
		expect(await code(lookupTicket("p1", "github", "4", deps))).toBe("TRACKER_NOT_SUPPORTED");
		expect(await code(lookupTicket("gone", "jira", "WP-1", deps))).toBe("TRACKER_TASK_NOT_FOUND");
		deps.adapters.jira = { ...adapter, available: () => false };
		expect(await code(lookupTicket("p1", "jira", "WP-1", deps))).toBe("TRACKER_NOT_CONFIGURED");
		expect(adapter.lookup).not.toHaveBeenCalled();
	});
});

describe("linking a card", () => {
	it("saves the ticket and writes one comment naming the card", async () => {
		const { adapter, comments } = memoryTracker();
		const { deps, written } = world({ priority: "high" }, adapter);

		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: true }, deps);

		expect(outcome.commentError).toBeUndefined();
		expect(outcome.metadata).toMatchObject({
			priority: "high",
			jiraIdentifier: "WP-1",
			jiraState: "To Do",
			trackerLinks: { jira: { title: "First", linkedAt: "2026-12-05T19:00:00.000Z", comment: "10" } },
		});
		expect(outcome.metadata).not.toHaveProperty("jiraType");
		expect(written).toHaveLength(1);
		expect(comments.get("10")).toEqual({
			key: "WP-1",
			text: expect.stringContaining("« Fix the checkout » (042-checkout) du projet Shop"),
		});
	});

	it("writes no comment unless asked", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world(undefined, adapter);
		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: false }, deps);
		expect(outcome.metadata.trackerLinks?.jira).toEqual({ title: "First", linkedAt: "2026-12-05T19:00:00.000Z" });
		expect(adapter.addComment).not.toHaveBeenCalled();
	});

	it("links the same ticket again without a second comment, keeping its date", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world(
			{ jiraIdentifier: "WP-1", trackerLinks: { jira: { comment: "3", linkedAt: "earlier" } } },
			adapter,
		);
		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: true }, deps);
		expect(adapter.addComment).not.toHaveBeenCalled();
		expect(outcome.metadata.trackerLinks?.jira).toEqual({ comment: "3", linkedAt: "earlier", title: "First" });
	});

	it("comments on a ticket an import linked", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({ jiraIdentifier: "WP-1", importSource: "jira" }, adapter);
		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: true }, deps);
		expect(outcome.metadata.trackerLinks?.jira?.comment).toBe("10");
	});

	it("moves to another ticket and takes its comment off the first", async () => {
		const { adapter, comments } = memoryTracker();
		comments.set("3", { key: "WP-1", text: "old" });
		const { deps } = world(
			{ jiraIdentifier: "WP-1", jiraPrLinked: "https://pr", trackerLinks: { jira: { comment: "3" } } },
			adapter,
		);
		const outcome = await linkTicket("p1", "t1", "jira", "WP-2", { comment: true }, deps);
		expect(adapter.deleteComment).toHaveBeenCalledWith(project, "WP-1", "3");
		expect(comments.has("3")).toBe(false);
		expect(outcome.metadata).toMatchObject({ jiraIdentifier: "WP-2", trackerLinks: { jira: { comment: "10" } } });
		expect(outcome.metadata).not.toHaveProperty("jiraPrLinked");
	});

	it("saves the link even when a comment cannot be written or removed", async () => {
		const { adapter } = memoryTracker();
		adapter.failComment = true;
		const { deps } = world({}, adapter);
		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: true }, deps);
		expect(outcome.commentError).toBe("no comment");
		expect(outcome.metadata.trackerLinks?.jira).not.toHaveProperty("comment");

		adapter.failComment = false;
		adapter.failDelete = true;
		const moved = world({ jiraIdentifier: "WP-1", trackerLinks: { jira: { comment: "3" } } }, adapter);
		const changed = await linkTicket("p1", "t1", "jira", "WP-2", { comment: false }, moved.deps);
		expect(changed.commentError).toBe("no delete");
		expect(changed.metadata.jiraIdentifier).toBe("WP-2");
	});

	it("refuses a card that is gone, a ticket the tracker does not know, a failed save", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({}, adapter);
		expect(await code(linkTicket("p1", "t9", "jira", "WP-1", { comment: true }, deps))).toBe(
			"TRACKER_TASK_NOT_FOUND",
		);
		expect(await code(linkTicket("p1", "t1", "jira", "WP-404", { comment: true }, deps))).toBe(
			"JIRA_ISSUE_NOT_FOUND",
		);
		deps.writeMetadata = () => false;
		expect(await code(linkTicket("p1", "t1", "jira", "WP-1", { comment: false }, deps))).toBe(
			"TRACKER_SAVE_FAILED",
		);
	});

	it("dates a link with the clock when none is given", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({}, adapter);
		deps.now = undefined;
		const outcome = await linkTicket("p1", "t1", "jira", "WP-1", { comment: false }, deps);
		expect(Date.parse(outcome.metadata.trackerLinks?.jira?.linkedAt ?? "")).not.toBeNaN();
	});
});

describe("unlinking a card", () => {
	it("removes the ticket and the comment written on it", async () => {
		const { adapter, comments } = memoryTracker();
		comments.set("3", { key: "WP-1", text: "x" });
		const { deps } = world(
			{ jiraIdentifier: "WP-1", jiraUrl: "u", priority: "low", trackerLinks: { jira: { comment: "3" } } },
			adapter,
		);
		const outcome = await unlinkTicket("p1", "t1", "jira", deps);
		expect(outcome).toEqual({ metadata: { priority: "low" } });
		expect(comments.size).toBe(0);
	});

	it("unlinks an imported card, which wrote no comment, and a tracker the app no longer reaches", async () => {
		const { deps } = world({ githubIssueNumber: 4, trackerLinks: { github: { comment: "1" } } });
		expect((await unlinkTicket("p1", "t1", "github", deps)).metadata).toEqual({});
		const { adapter } = memoryTracker();
		const imported = world({ jiraIdentifier: "WP-1" }, adapter);
		await unlinkTicket("p1", "t1", "jira", imported.deps);
		expect(adapter.deleteComment).not.toHaveBeenCalled();
	});

	it("unlinks even when the comment cannot be removed, and says why", async () => {
		const { adapter } = memoryTracker();
		adapter.failDelete = true;
		const { deps } = world({ jiraIdentifier: "WP-1", trackerLinks: { jira: { comment: "3" } } }, adapter);
		const outcome = await unlinkTicket("p1", "t1", "jira", deps);
		expect(outcome.commentError).toBe("no delete");
		expect(outcome.metadata).toEqual({});
	});

	it("refuses a card that is gone or not linked, and a failed save", async () => {
		const { adapter } = memoryTracker();
		const { deps } = world({}, adapter);
		expect(await code(unlinkTicket("p1", "t9", "jira", deps))).toBe("TRACKER_TASK_NOT_FOUND");
		expect(await code(unlinkTicket("p1", "t1", "jira", deps))).toBe("TRACKER_NOT_LINKED");
		const linked = world({ jiraIdentifier: "WP-1" }, adapter);
		linked.deps.writeMetadata = () => false;
		expect(await code(unlinkTicket("p1", "t1", "jira", linked.deps))).toBe("TRACKER_SAVE_FAILED");
	});
});
