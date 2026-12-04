/**
 * Server mode: a server project's costs, dashboard and sessions when the
 * server says no or says something else. A refusal is passed on, an answer
 * without a summary or snapshot is an error, a session that is not one is
 * none, and a phase without a name is left out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

const authedFetch = vi.hoisted(() => vi.fn());
vi.mock("../server-connection", () => ({ authedFetch }));

import { fetchServerCostSummary, fetchServerDashboard, toSession } from "../server-workspace";

const project = { id: "p1", path: "/nowhere/mirror" } as Project;

beforeEach(() => {
	authedFetch.mockReset();
});

describe("a server project's costs and dashboard", () => {
	it("pass on the server's refusal", async () => {
		authedFetch.mockResolvedValue({ ok: false, error: "Missing permission: analytics.view" });
		expect(await fetchServerCostSummary(project)).toEqual({ success: false, error: "Missing permission: analytics.view" });
		expect(await fetchServerDashboard(project)).toEqual({ success: false, error: "Missing permission: analytics.view" });
	});

	it("are an error when the answer has no summary or snapshot", async () => {
		authedFetch.mockResolvedValue({ ok: true, data: { summary: "none", snapshot: [] } });
		expect(await fetchServerCostSummary(project)).toEqual({ success: false, error: "Unexpected answer from the server" });
		expect(await fetchServerDashboard(project)).toEqual({ success: false, error: "Unexpected answer from the server" });
	});
});

describe("a server session", () => {
	it("is none when it is not a record, and keeps only the phases that have a name", () => {
		expect(toSession(["run-1"])).toBeNull();
		const session = toSession({
			id: "run-1",
			kind: "run",
			status: "running",
			started_at: "2026-12-04T08:00:00Z",
			phases: [{ name: "coding", tokens: 120 }, { tokens: 5 }, "qa"],
		});
		expect(session?.phases).toEqual([{ name: "coding", status: "running", tokens: 120 }]);
	});
});
