/**
 * What the server says about a project's automations, read again before the
 * panel shows it: a status that is not one is dropped, its error detail kept,
 * an activity line keeps its card, https link, reason and detail, and a line
 * missing its date, rule or outcome (or not a line at all) is left out.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../server-connection", () => ({ authedFetch: vi.fn() }));

import { toAutomationsState } from "../server-automations";

const rule = {
	id: "r-000000000001",
	name: "Issues",
	enabled: true,
	trigger: { type: "issue_labeled", label: "wp" },
	draft: true,
	dailyCap: 3,
	createdAt: "2026-11-01T08:00:00.000Z",
};
const other = { ...rule, id: "r-000000000002" };

describe("the automations state from the server", () => {
	it("keeps a status's error detail, and drops a status that is not one", () => {
		const state = toAutomationsState({
			rules: [rule, other],
			statuses: {
				[rule.id]: { createdToday: 1, deferred: 0, lastError: "forge_error", lastErrorDetail: "HTTP 502" },
				[other.id]: "broken",
			},
		});
		expect(state?.statuses).toEqual({
			[rule.id]: { createdToday: 1, deferred: 0, lastError: "forge_error", lastErrorDetail: "HTTP 502" },
		});
		expect(state?.activity).toEqual([]);
	});

	it("keeps what an activity line says, and leaves out a line that is incomplete or not one", () => {
		const done = {
			at: "2026-12-04T08:00:00Z",
			ruleId: rule.id,
			outcome: "created",
			specId: "012-fix-login",
			url: "https://github.com/acme/shop/issues/4",
			reason: "daily_cap",
			detail: "Created from issue #4",
		};
		const state = toAutomationsState({
			rules: [rule],
			activity: [
				done,
				{ ...done, url: "javascript:alert(1)", specId: "", reason: "", detail: "" },
				{ ...done, outcome: "" },
				{ at: done.at, outcome: "created" },
				"created",
			],
		});
		expect(state?.activity).toEqual([
			{
				at: done.at,
				ruleId: rule.id,
				ruleName: "",
				outcome: "created",
				subject: "",
				specId: "012-fix-login",
				url: "https://github.com/acme/shop/issues/4",
				reason: "daily_cap",
				detail: "Created from issue #4",
			},
			{ at: done.at, ruleId: rule.id, ruleName: "", outcome: "created", subject: "" },
		]);
	});
});
