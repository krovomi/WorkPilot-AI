/**
 * The one model of a card linked to a ticket: keys as each tracker writes
 * them, the links read from the fields every import already writes, and the
 * metadata changes that link or unlink a card.
 */
import { describe, expect, it } from "vitest";
import {
	cardTrackerLinks,
	isLinkedByHand,
	isTrackerKind,
	isTrackerLinkErrorCode,
	linkPatch,
	MAX_TICKET_TITLE,
	normalizeTrackerKey,
	TRACKER_KINDS,
	trackerKeyLabel,
	trackerKeyOf,
	unlinkPatch,
} from "../tracker-links";
import type { TaskMetadata } from "../types";

describe("the trackers", () => {
	it("are a closed list", () => {
		for (const kind of TRACKER_KINDS) expect(isTrackerKind(kind)).toBe(true);
		for (const value of ["linear", "JIRA", "", 3, null]) expect(isTrackerKind(value)).toBe(false);
	});

	it("name their refusals by code", () => {
		expect(isTrackerLinkErrorCode("TRACKER_INVALID_KEY")).toBe(true);
		expect(isTrackerLinkErrorCode("JIRA_AUTH_FAILED")).toBe(false);
		expect(isTrackerLinkErrorCode(1)).toBe(false);
	});
});

describe("a key typed or pasted", () => {
	it("reads a Jira key, upper case, or its issue address", () => {
		expect(normalizeTrackerKey("jira", " wp-12 ")).toBe("WP-12");
		expect(normalizeTrackerKey("jira", "https://acme.atlassian.net/browse/WP-7?focus=1")).toBe("WP-7");
		expect(normalizeTrackerKey("jira", "https://jira.acme.org/browse/AB_C-3/")).toBe("AB_C-3");
		for (const bad of ["12", "WP", "WP-", "../WP-1", "WP-1/comment", "https://x/browse/1-2"]) {
			expect(normalizeTrackerKey("jira", bad)).toBeNull();
		}
	});

	it("reads a forge or Azure DevOps number, with or without #, or its address", () => {
		expect(normalizeTrackerKey("github", "#42")).toBe("42");
		expect(normalizeTrackerKey("gitlab", "042")).toBe("42");
		expect(normalizeTrackerKey("azure-devops", "ADO-12345")).toBe("12345");
		expect(normalizeTrackerKey("github", "https://github.com/acme/shop/issues/42")).toBe("42");
		expect(normalizeTrackerKey("gitlab", "https://gitlab.com/acme/shop/-/issues/9#note_1")).toBe("9");
		expect(normalizeTrackerKey("bitbucket", "https://bitbucket.org/acme/shop/issues/5/a-title")).toBe("5");
		expect(normalizeTrackerKey("azure-devops", "https://dev.azure.com/acme/shop/_workitems/edit/77")).toBe("77");
	});

	it("refuses what names no ticket", () => {
		for (const bad of ["", "  ", "0", "#0", "-3", "4.2", "abc", "#", "https://github.com/acme/shop/pull/4"]) {
			expect(normalizeTrackerKey("github", bad)).toBeNull();
		}
		expect(normalizeTrackerKey("github", "1".repeat(13))).toBeNull();
		expect(normalizeTrackerKey("github", `#${"1".repeat(2050)}`)).toBeNull();
		expect(normalizeTrackerKey("jira", 12)).toBeNull();
	});

	it("is shown as people read it", () => {
		expect(trackerKeyLabel("jira", "WP-1")).toBe("WP-1");
		expect(trackerKeyLabel("github", "4")).toBe("#4");
	});
});

describe("the tickets a card is linked to", () => {
	it("are read from what each import writes", () => {
		const metadata: TaskMetadata = {
			jiraIdentifier: "wp-3",
			jiraUrl: "https://acme.atlassian.net/browse/WP-3",
			jiraState: "To Do",
			azureDevOpsIdentifier: "ADO-12",
			githubIssueNumber: 4,
			githubUrl: "https://github.com/acme/shop/issues/4",
			gitlabIssueIid: 0,
			bitbucketIssueId: 9,
			trackerLinks: { github: { title: "Fix it", linkedAt: "2026-12-05T10:00:00.000Z", comment: "77" } },
		};
		const links = cardTrackerLinks(metadata);
		expect(links.map((l) => [l.tracker, l.key, l.label])).toEqual([
			["jira", "WP-3", "WP-3"],
			["azure-devops", "12", "#12"],
			["github", "4", "#4"],
			["bitbucket", "9", "#9"],
		]);
		expect(links[0]).toMatchObject({ url: "https://acme.atlassian.net/browse/WP-3", state: "To Do" });
		expect(links[1].url).toBeUndefined();
		expect(links[2]).toMatchObject({ title: "Fix it", record: { comment: "77" } });
		expect(isLinkedByHand(metadata, "github")).toBe(true);
		expect(isLinkedByHand(metadata, "jira")).toBe(false);
		expect(isLinkedByHand(undefined, "jira")).toBe(false);
	});

	it("are none without metadata or with keys no tracker writes", () => {
		expect(cardTrackerLinks(undefined)).toEqual([]);
		expect(
			cardTrackerLinks({ jiraIdentifier: "nope", azureDevOpsIdentifier: "ADO-x", githubIssueNumber: -1 }),
		).toEqual([]);
		expect(trackerKeyOf({ azureDevOpsIdentifier: "123" }, "azure-devops")).toBe("123");
		expect(trackerKeyOf({ jiraIdentifier: 3 as unknown as string }, "jira")).toBeNull();
	});
});

describe("linking a card", () => {
	const ticket = {
		tracker: "jira" as const,
		key: "WP-12",
		url: "https://acme.atlassian.net/browse/WP-12",
		title: "Checkout fails",
		state: "In Progress",
		type: "Bug",
	};

	it("writes the ticket where an import would, and what the link adds", () => {
		const patch = linkPatch({}, ticket, { linkedAt: "2026-12-05T10:00:00.000Z", comment: "5" });
		expect(patch).toMatchObject({
			jiraIdentifier: "WP-12",
			jiraUrl: ticket.url,
			jiraState: "In Progress",
			jiraType: "Bug",
			trackerLinks: { jira: { title: "Checkout fails", linkedAt: "2026-12-05T10:00:00.000Z", comment: "5" } },
		});
		// Nothing written back for an earlier ticket survives a new link.
		expect(patch.jiraPrLinked).toBeNull();
	});

	it("keeps what was written back when the ticket is the same", () => {
		const metadata: TaskMetadata = {
			jiraIdentifier: "WP-12",
			jiraPrLinked: "https://github.com/acme/shop/pull/1",
			trackerLinks: { jira: { comment: "5", linkedAt: "then" }, github: { title: "x" } },
		};
		const patch = linkPatch(metadata, { ...ticket, state: undefined, type: undefined }, { linkedAt: "then" });
		expect(patch).not.toHaveProperty("jiraPrLinked");
		expect(patch.jiraState).toBeNull();
		expect(patch.trackerLinks).toEqual({
			github: { title: "x" },
			jira: { comment: "5", linkedAt: "then", title: "Checkout fails" },
		});
	});

	it("starts clean on another ticket", () => {
		const metadata: TaskMetadata = { jiraIdentifier: "WP-1", jiraMovedOnPr: "3", jiraSprint: { id: 1, name: "S", state: "active" } };
		const patch = linkPatch(metadata, ticket, {});
		expect(patch.jiraMovedOnPr).toBeNull();
		expect(patch.jiraSprint).toBeNull();
		expect(patch.jiraIdentifier).toBe("WP-12");
	});

	it("stores each tracker's identifier as its import does, and bounds the title", () => {
		const long = "x".repeat(MAX_TICKET_TITLE + 50);
		const ado = linkPatch({}, { tracker: "azure-devops", key: "77", url: "u", title: long }, {});
		expect(ado.azureDevOpsIdentifier).toBe("ADO-77");
		expect((ado.trackerLinks as Record<string, { title: string }>)["azure-devops"].title).toHaveLength(
			MAX_TICKET_TITLE,
		);
		expect(linkPatch({}, { tracker: "github", key: "4", url: "u", title: "t" }, {}).githubIssueNumber).toBe(4);
		expect(linkPatch({}, { tracker: "gitlab", key: "5", url: "u", title: "t" }, {}).gitlabIssueIid).toBe(5);
		expect(linkPatch({}, { tracker: "bitbucket", key: "6", url: "u", title: "t" }, {}).bitbucketIssueId).toBe(6);
		expect(
			linkPatch(undefined, { tracker: "github", key: "4", url: "u", title: "t" }, { title: "kept" }).trackerLinks,
		).toEqual({ github: { title: "kept" } });
	});
});

describe("unlinking a card", () => {
	it("removes the ticket, what was written back and the link's record", () => {
		const patch = unlinkPatch({ jiraIdentifier: "WP-1", trackerLinks: { jira: { comment: "1" } } }, "jira");
		expect(patch).toMatchObject({
			jiraIdentifier: null,
			jiraUrl: null,
			jiraState: null,
			jiraType: null,
			jiraPrLinked: null,
			jiraRefreshedAt: null,
			trackerLinks: null,
		});
	});

	it("keeps the other trackers' records and a forge batch goes with its issue", () => {
		const patch = unlinkPatch(
			{ githubIssueNumber: 1, githubIssueNumbers: [1, 2], trackerLinks: { github: {}, jira: { title: "t" } } },
			"github",
		);
		expect(patch).toEqual({
			githubIssueNumber: null,
			githubUrl: null,
			githubIssueNumbers: null,
			trackerLinks: { jira: { title: "t" } },
		});
		expect(unlinkPatch(undefined, "gitlab")).toEqual({ gitlabIssueIid: null, gitlabUrl: null, trackerLinks: null });
	});
});
