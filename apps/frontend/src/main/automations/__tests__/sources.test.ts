/**
 * The sources say what happened, and only what happened after the rule: an
 * issue labelled before it, a run still going, a slot not reached yet are
 * not events. A source that cannot be read throws instead of answering empty.
 */
import { describe, expect, it, vi } from "vitest";
import type { AutomationRule, Project, ScheduleTrigger } from "../../../shared/types";
import type { PipelineProviderAdapter, PipelineRun } from "../../ci-pipeline-providers";
import {
	ciFailedEvents,
	issueKey,
	issueLabeledEvents,
	prKey,
	prOpenedEvents,
	SourceError,
	nextScheduleSlot,
	scheduleEvents,
	scheduleSlot,
} from "../sources";

const CREATED = "2026-10-20T00:00:00.000Z";
const project = { id: "p1", path: "/p", autoBuildPath: ".workpilot", settings: { mainBranch: "develop" } } as unknown as Project;

function rule<T extends AutomationRule["trigger"]>(trigger: T) {
	return {
		id: "r-000000000001",
		name: "rule",
		enabled: true,
		trigger,
		draft: true,
		dailyCap: 3,
		createdAt: CREATED,
	} as AutomationRule & { trigger: T };
}

function github(routes: Record<string, unknown>) {
	const fetch = vi.fn(async (endpoint: string) => {
		const match = Object.keys(routes).find((prefix) => endpoint.startsWith(prefix));
		if (!match) throw new Error(`unexpected ${endpoint}`);
		return routes[match];
	});
	return { repo: "acme/app", fetch };
}

const labeled = (at: string, name = "WorkPilot") => ({ event: "labeled", created_at: at, label: { name } });

describe("issueLabeledEvents", () => {
	const trigger = { type: "issue_labeled", label: "workpilot" } as const;

	it("turns an issue labelled after the rule into an event", async () => {
		const source = github({
			"/repos/acme/app/issues?": [
				{ number: 7, title: "Login fails", body: "steps", html_url: "https://github.com/acme/app/issues/7", labels: [{ name: "WorkPilot" }, "bug"] },
			],
			"/repos/acme/app/issues/7/events": [labeled("2026-10-19T00:00:00Z", "other"), labeled("2026-10-21T08:00:00Z")],
		});
		const result = await issueLabeledEvents(rule(trigger), source, () => false);
		expect(result.ignored).toEqual([]);
		expect(result.events).toHaveLength(1);
		expect(result.events[0]).toMatchObject({
			key: issueKey("acme/app", 7),
			subject: "#7",
			title: "Login fails",
			issue: { number: 7, labels: ["WorkPilot", "bug"] },
		});
		expect(result.events[0].description).toContain("steps");
		const list = source.fetch.mock.calls[0][0];
		expect(list).toContain("labels=workpilot");
		expect(list).toContain(`since=${encodeURIComponent(CREATED)}`);
	});

	it("ignores an issue that had the label before the rule, and pull requests", async () => {
		const source = github({
			"/repos/acme/app/issues?": [
				{ number: 3, title: "Old", html_url: "u", labels: [] },
				{ number: 4, title: "PR", html_url: "u", labels: [], pull_request: {} },
			],
			"/repos/acme/app/issues/3/events": [labeled("2026-10-01T00:00:00Z")],
		});
		const result = await issueLabeledEvents(rule(trigger), source, () => false);
		expect(result.events).toEqual([]);
		expect(result.ignored).toEqual([{ key: issueKey("acme/app", 3), subject: "#3", reason: "label_predates_rule" }]);
		expect(source.fetch.mock.calls.some(([e]) => e.includes("/issues/4/"))).toBe(false);
	});

	it("reads five full pages of events at most, and an events answer that is not a list as no label", async () => {
		const full = Array.from({ length: 100 }, () => labeled("2026-10-01T00:00:00Z"));
		const source = github({
			"/repos/acme/app/issues?": [
				{ number: 5, title: "Busy", html_url: "u", labels: [] },
				{ number: 6, title: "Odd", html_url: "u", labels: [] },
			],
			"/repos/acme/app/issues/5/events": full,
			"/repos/acme/app/issues/6/events": { message: "Not Found" },
		});
		const result = await issueLabeledEvents(rule(trigger), source, () => false);
		expect(result.events).toEqual([]);
		expect(result.ignored.map((i) => i.subject)).toEqual(["#5", "#6"]);
		expect(source.fetch.mock.calls.filter(([e]) => e.includes("/issues/5/events"))).toHaveLength(5);
	});

	it("does not re-read an issue the ledger already answered", async () => {
		const source = github({ "/repos/acme/app/issues?": [{ number: 9, title: "x", html_url: "u", labels: [] }] });
		const result = await issueLabeledEvents(rule(trigger), source, () => true);
		expect(result).toEqual({ events: [], ignored: [] });
		expect(source.fetch).toHaveBeenCalledTimes(1);
	});

	it("throws on an answer that is not a list", async () => {
		const source = github({ "/repos/acme/app/issues?": { message: "Bad credentials" } });
		await expect(issueLabeledEvents(rule(trigger), source, () => false)).rejects.toThrow(/list/);
	});
});

function adapter(run: PipelineRun | null, errors: string[] = []): PipelineProviderAdapter {
	return {
		id: "github-actions",
		label: "GitHub Actions",
		fetchLatestRun: vi.fn(async () => run),
		fetchRunErrors: vi.fn(async () => errors),
	} as unknown as PipelineProviderAdapter;
}

describe("prOpenedEvents", () => {
	const trigger = { type: "pr_opened" } as const;
	const pull = (number: number, login: string, extra: object = {}) => ({
		number,
		html_url: `https://github.com/acme/app/pull/${number}`,
		created_at: "2026-10-21T00:00:00Z",
		user: { login, type: "User" },
		...extra,
	});

	it("turns another person's PR opened after the rule into a review, oldest first", async () => {
		const source = github({
			"/repos/acme/app/pulls?": [
				pull(9, "bob"),
				pull(8, "Leub"),
				pull(7, "dependabot[bot]", { user: { login: "dependabot[bot]", type: "Bot" } }),
				pull(6, "carol", { draft: true }),
				pull(5, "dave", { created_at: "2026-10-19T00:00:00Z" }),
				pull(4, "erin"),
			],
			"/user": { login: "leub" },
		});
		const result = await prOpenedEvents(rule(trigger), source, () => false);
		expect(result.events.map((e) => e.pr?.number)).toEqual([4, 9]);
		expect(result.events[1]).toMatchObject({
			key: prKey("acme/app", 9),
			subject: "PR #9",
			url: "https://github.com/acme/app/pull/9",
			// Nothing of the PR's own text goes through the rule.
			description: "",
		});
		expect(result.ignored).toEqual([
			{ key: prKey("acme/app", 7), subject: "PR #7", reason: "bot_author" },
			{ key: prKey("acme/app", 8), subject: "PR #8", reason: "own_pr" },
		]);
	});

	it("asks GitHub for the rule's base branch only, and skips what was already seen", async () => {
		const source = github({ "/repos/acme/app/pulls?": [pull(3, "bob")], "/user": { login: "leub" } });
		const seen = await prOpenedEvents(rule({ type: "pr_opened", base: "release/2.0" }), source, () => true);
		expect(seen.events).toEqual([]);
		expect(source.fetch.mock.calls[0][0]).toContain("&base=release%2F2.0&");
		// Nothing left to check: who the token belongs to is not asked.
		expect(source.fetch).toHaveBeenCalledTimes(1);
	});

	it("fails rather than review the person's own PRs when GitHub does not say who they are", async () => {
		const source = github({ "/repos/acme/app/pulls?": [pull(3, "bob")], "/user": {} });
		await expect(prOpenedEvents(rule(trigger), source, () => false)).rejects.toThrow(/whose token/);
	});

	it("refuses an answer that is not a list, and a PR number that is not one", async () => {
		await expect(
			prOpenedEvents(rule(trigger), github({ "/repos/acme/app/pulls?": { message: "Not Found" } }), () => false),
		).rejects.toThrow(/list/);
		const odd = github({
			"/repos/acme/app/pulls?": [pull(-1, "bob"), { ...pull(2, "bob"), number: "2; rm" }],
			"/user": { login: "leub" },
		});
		expect((await prOpenedEvents(rule(trigger), odd, () => false)).events).toEqual([]);
	});
});

describe("ciFailedEvents", () => {
	const trigger = { type: "ci_failed" } as const;
	const failed: PipelineRun = { state: "failed", runId: 418, runNumber: "#418", definitionName: "CI", webUrl: "https://ci/418" };

	it("makes the latest failed run on the base branch an event", async () => {
		const ci = adapter(failed, ['[test] step "pytest" failure']);
		const result = await ciFailedEvents(rule(trigger), project, ci);
		expect(ci.fetchLatestRun).toHaveBeenCalledWith("develop");
		expect(result.events).toHaveLength(1);
		expect(result.events[0]).toMatchObject({
			key: "ci:github-actions:develop:418",
			subject: "CI #418 on develop",
			url: "https://ci/418",
		});
		expect(result.events[0].description).toContain('step "pytest" failure');
		expect(result.events[0].description).toContain("do not skip, disable or loosen a test");
	});

	it("waits for a run that is still going, and ends the streak on green", async () => {
		expect(await ciFailedEvents(rule(trigger), project, adapter({ ...failed, state: "running" }))).toEqual({
			events: [],
			ignored: [],
		});
		expect(await ciFailedEvents(rule(trigger), project, adapter({ ...failed, state: "succeeded" }))).toEqual({
			events: [],
			ignored: [],
			green: true,
		});
		expect((await ciFailedEvents(rule(trigger), project, adapter(null))).events).toEqual([]);
	});

	it("still reports the failure when its details cannot be read", async () => {
		const ci = adapter(failed);
		vi.mocked(ci.fetchRunErrors).mockRejectedValue(new Error("403"));
		const result = await ciFailedEvents(rule({ type: "ci_failed", branch: "main" }), project, ci);
		expect(result.events[0].key).toBe("ci:github-actions:main:418");
		expect(result.events[0].description).toContain("did not say which step failed");
	});

	it("says no CI provider is configured rather than seeing no failure", async () => {
		await expect(ciFailedEvents(rule(trigger), project, null)).rejects.toBeInstanceOf(SourceError);
	});
});

describe("scheduleEvents", () => {
	const trigger: ScheduleTrigger = { type: "schedule", time: "09:00", days: [1, 3], title: "Audit", prompt: "Check" };
	// 2026-10-26 is a Monday.
	const at = (h: number, m = 0) => new Date(2026, 9, 26, h, m);

	it("fires once the time has passed on a chosen day", () => {
		expect(scheduleEvents(rule(trigger), at(8, 59)).events).toEqual([]);
		const result = scheduleEvents(rule(trigger), at(9, 1));
		expect(result.events).toEqual([
			{ key: "schedule:r-000000000001:2026-10-26", subject: "2026-10-26", title: "Audit", description: "Check" },
		]);
	});

	it("does not fire on another day, nor for a rule made after the slot", () => {
		expect(scheduleEvents(rule(trigger), new Date(2026, 9, 27, 10)).events).toEqual([]);
		const late = { ...rule(trigger), createdAt: at(9, 30).toISOString() };
		expect(scheduleEvents(late, at(10)).events).toEqual([]);
	});
});

describe("cron schedules", () => {
	const cron: ScheduleTrigger = { type: "schedule", cron: "*/15 9-17 * * 1-5", title: "Sweep", prompt: "Sweep it" };
	const at = (day: number, h: number, m = 0) => new Date(2026, 9, day, h, m);

	it("fires the latest slot of the day once, keyed by its minute", () => {
		expect(scheduleEvents(rule(cron), at(26, 8, 59)).events).toEqual([]);
		expect(scheduleEvents(rule(cron), at(26, 10, 44)).events).toEqual([
			{
				key: "schedule:r-000000000001:2026-10-26T10:30",
				subject: "2026-10-26 10:30",
				title: "Sweep",
				description: "Sweep it",
			},
		]);
		// Saturday is not a day of the expression.
		expect(scheduleEvents(rule(cron), at(31, 10)).events).toEqual([]);
		const late = { ...rule(cron), createdAt: at(26, 10, 40).toISOString() };
		expect(scheduleEvents(late, at(26, 10, 44)).events).toEqual([]);
	});

	it("has no slot for an expression it cannot read", () => {
		const broken = { ...cron, cron: "not cron" };
		expect(scheduleSlot(broken, at(26, 10))).toBeNull();
		expect(nextScheduleSlot(broken, at(26, 10))).toBeNull();
	});

	it("names the next slot of a cron rule and of a rule of days", () => {
		expect(nextScheduleSlot(cron, at(26, 10, 44))).toEqual(at(26, 10, 45));
		const days: ScheduleTrigger = { type: "schedule", time: "09:00", days: [1, 3], title: "A", prompt: "B" };
		// Monday 26 at 10:00: Wednesday 28, then Monday 2 November.
		expect(nextScheduleSlot(days, at(26, 10))).toEqual(at(28, 9));
		expect(nextScheduleSlot(days, at(26, 8))).toEqual(at(26, 9));
		expect(nextScheduleSlot(days, at(28, 9))).toEqual(new Date(2026, 10, 2, 9));
		expect(nextScheduleSlot({ ...days, days: [] }, at(26, 10))).toBeNull();
	});
});
