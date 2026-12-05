/**
 * @vitest-environment node
 *
 * A server project's card linked to a ticket: every call goes to the
 * server's routes with the project id, the card is read again for its
 * metadata, and the server's refusals reach the screen as the codes it
 * translates.
 */
import { describe, expect, it } from "vitest";
import type { IPCResult, Project, Task } from "../../../shared/types";
import { TrackerLinkError } from "../adapter";
import {
	isServerProject,
	type ServerLinkDeps,
	serverAvailableTrackers,
	serverFailure,
	serverLinkTicket,
	serverLookupTicket,
	serverUnlinkTicket,
} from "../server-links";

const project = { id: "s 1", name: "Team", path: "/mirror" } as Project;

function deps(answers: Record<string, unknown>, extra: Partial<ServerLinkDeps> = {}) {
	const calls: [string, string, unknown][] = [];
	const server: ServerLinkDeps = {
		fetch: async <T>(pathName: string, method: string, body?: unknown) => {
			calls.push([method, pathName, body]);
			const answer = answers[`${method} ${pathName.split("?")[0]}`];
			if (answer instanceof Error) return { ok: false as const, error: answer.message };
			if (answer && typeof answer === "object" && "refused" in answer) {
				return { ok: false as const, error: (answer as { refused: unknown }).refused };
			}
			return { ok: true as const, data: answer as T };
		},
		project: (id) => (id === "s 1" ? project : undefined),
		card: (taskId) => (taskId === "server-task" ? { project, cardId: "007 x" } : null),
		reread: async (): Promise<IPCResult<Task>> => ({ success: true, data: { metadata: { jiraIdentifier: "WP-1" } } as Task }),
		language: () => "en",
		...extra,
	};
	return { calls, server };
}

describe("a server project's tracker links", () => {
	it("knows a server project from a local one", () => {
		const { server } = deps({});
		expect(isServerProject("s 1", server)).toBe(true);
		expect(isServerProject("local", server)).toBe(false);
	});

	it("lists the trackers the server allows, and only known ones", async () => {
		const { calls, server } = deps({ "GET /api/board/tracker-links": { trackers: ["jira", "svn", 3] } });
		expect(await serverAvailableTrackers("s 1", server)).toEqual(["jira"]);
		expect(calls[0][1]).toBe("/api/board/tracker-links?project_id=s%201");
		const empty = deps({ "GET /api/board/tracker-links": null });
		expect(await serverAvailableTrackers("s 1", empty.server)).toEqual([]);
	});

	it("reads a ticket as the server answers it", async () => {
		const { calls, server } = deps({
			"POST /api/board/tracker-links/jira/lookup": {
				ticket: { key: "WP-1", url: "https://j/WP-1", title: "Login", state: "To Do", type: null },
				cardId: null,
			},
		});
		expect(await serverLookupTicket("s 1", "jira", "wp-1", server)).toEqual({
			tracker: "jira",
			key: "WP-1",
			url: "https://j/WP-1",
			title: "Login",
			state: "To Do",
			type: undefined,
		});
		expect(calls[0]).toEqual(["POST", "/api/board/tracker-links/jira/lookup?project_id=s%201", { key: "wp-1" }]);
		const bare = deps({ "POST /api/board/tracker-links/jira/lookup": {} });
		expect(await serverLookupTicket("s 1", "jira", "WP-3", bare.server)).toEqual({
			tracker: "jira",
			key: "WP-3",
			url: "",
			title: "",
			state: undefined,
			type: undefined,
		});
	});

	it("links and unlinks the card, then reads it again", async () => {
		const path = "/api/board/cards/007%20x/tracker-links/jira";
		const { calls, server } = deps(
			{ [`PUT ${path}`]: { links: [], commentError: "JIRA_TOKEN_MISSING" }, [`DELETE ${path}`]: { links: [] } },
			{ language: () => "fr" },
		);
		expect(await serverLinkTicket("s 1", "server-task", "jira", "WP-1", { comment: true }, server)).toEqual({
			metadata: { jiraIdentifier: "WP-1" },
			commentError: "TRACKER_TOKEN_MISSING",
		});
		expect(await serverUnlinkTicket("s 1", "server-task", "jira", server)).toEqual({
			metadata: { jiraIdentifier: "WP-1" },
		});
		expect(calls).toEqual([
			["PUT", `${path}?project_id=s%201`, { key: "WP-1", comment: true, language: "fr" }],
			["DELETE", `${path}?project_id=s%201`, undefined],
		]);
		const english = deps({ [`PUT ${path}`]: {} });
		await serverLinkTicket("s 1", "server-task", "jira", "WP-1", { comment: false }, english.server);
		expect(english.calls[0][2]).toEqual({ key: "WP-1", comment: false, language: "en" });
	});

	it("refuses a card of another project, and one the server no longer has", async () => {
		const { server } = deps({ "PUT /api/board/cards/007%20x/tracker-links/jira": {} });
		await expect(serverLinkTicket("s 2", "server-task", "jira", "WP-1", { comment: true }, server)).rejects.toEqual(
			new TrackerLinkError("TRACKER_TASK_NOT_FOUND"),
		);
		await expect(serverUnlinkTicket("s 1", "other", "jira", server)).rejects.toBeInstanceOf(TrackerLinkError);
		const gone = deps(
			{ "DELETE /api/board/cards/007%20x/tracker-links/jira": {} },
			{ reread: async () => ({ success: false, error: "Board unavailable" }) },
		);
		await expect(serverUnlinkTicket("s 1", "server-task", "jira", gone.server)).rejects.toMatchObject({
			code: "TRACKER_TASK_NOT_FOUND",
		});
		const noMetadata = deps(
			{ "DELETE /api/board/cards/007%20x/tracker-links/jira": {} },
			{ reread: async () => ({ success: true, data: {} as Task }) },
		);
		expect(await serverUnlinkTicket("s 1", "server-task", "jira", noMetadata.server)).toEqual({ metadata: {} });
	});

	it("words the server's refusals as the screen translates them", async () => {
		const refuse = (refused: unknown) => deps({ "GET /api/board/tracker-links": { refused } }).server;
		await expect(serverAvailableTrackers("s 1", refuse({ code: "TRACKER_INVALID_KEY" }))).rejects.toMatchObject({
			code: "TRACKER_INVALID_KEY",
		});
		await expect(serverAvailableTrackers("s 1", refuse({ code: "JIRA_AUTH_FAILED" }))).rejects.toThrow(
			"JIRA_AUTH_FAILED",
		);
		await expect(serverAvailableTrackers("s 1", refuse("HTTP 502"))).rejects.toThrow("HTTP 502");
		expect(serverFailure({ code: "JIRA_HOST_NOT_ALLOWED" })).toBe("TRACKER_NOT_CONFIGURED");
		expect(serverFailure({ code: "JIRA_NOT_CONFIGURED" })).toBe("TRACKER_NOT_CONFIGURED");
		expect(serverFailure({ code: "JIRA_ISSUE_NOT_FOUND" })).toBe("TRACKER_TICKET_NOT_FOUND");
		expect(serverFailure("Missing permission: integration.read")).toBe("TRACKER_FORBIDDEN");
		expect(serverFailure("Requires project role 'member'")).toBe("TRACKER_FORBIDDEN");
		expect(serverFailure("TRACKER_FORBIDDEN")).toBe("TRACKER_FORBIDDEN");
		expect(serverFailure(null)).toBe("TRACKER_SAVE_FAILED");
		expect(serverFailure({ code: 4 })).toBe("TRACKER_SAVE_FAILED");
	});
});
