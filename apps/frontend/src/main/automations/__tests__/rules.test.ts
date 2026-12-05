/**
 * A rule comes from the renderer: every field is checked, and what does not
 * pass is refused with a reason, never stored half-right.
 */
import { describe, expect, it } from "vitest";
import type { AutomationRule } from "../../../shared/types";
import { isRuleId, MAX_CHAIN_STEPS, MAX_DAILY_CAP, parseRule, parseStoredRule } from "../rules";

const NOW = new Date("2026-10-26T10:00:00.000Z");
const issueRule = {
	name: "Labelled issues",
	trigger: { type: "issue_labeled", label: "workpilot" },
};

describe("parseRule", () => {
	it("keeps a valid rule, draft and capped by default", () => {
		const rule = parseRule(issueRule, undefined, NOW) as AutomationRule;
		expect(typeof rule).toBe("object");
		expect(isRuleId(rule.id)).toBe(true);
		expect(rule).toMatchObject({
			name: "Labelled issues",
			enabled: true,
			draft: true,
			dailyCap: 3,
			createdAt: NOW.toISOString(),
			trigger: { type: "issue_labeled", label: "workpilot" },
		});
		expect(rule.kind).toBeUndefined();
		expect(rule.engine).toBeUndefined();
	});

	it("starts cards at once only when draft is turned off explicitly", () => {
		expect((parseRule({ ...issueRule, draft: false }) as AutomationRule).draft).toBe(false);
		expect((parseRule({ ...issueRule, draft: "no" }) as AutomationRule).draft).toBe(true);
	});

	it("refuses what it cannot trust", () => {
		expect(parseRule(null)).toMatch(/object/);
		expect(parseRule({ ...issueRule, name: " " })).toMatch(/name/);
		expect(parseRule({ ...issueRule, name: "a\nb" })).toMatch(/name/);
		expect(parseRule({ ...issueRule, trigger: { type: "webhook" } })).toMatch(/Unknown trigger/);
		expect(parseRule({ ...issueRule, trigger: { type: "issue_labeled", label: "" } })).toMatch(/label/);
		expect(parseRule({ ...issueRule, trigger: { type: "issue_labeled", label: "a,b" } })).toMatch(/comma/);
		expect(parseRule({ ...issueRule, kind: "deploy" })).toMatch(/kind/);
		expect(parseRule({ ...issueRule, dailyCap: 0 })).toMatch(/daily cap/);
		expect(parseRule({ ...issueRule, dailyCap: MAX_DAILY_CAP + 1 })).toMatch(/daily cap/);
		expect(parseRule({ ...issueRule, dailyCap: 1.5 })).toMatch(/daily cap/);
		expect(
			parseRule({ ...issueRule, engine: { provider: "../x", model: "m", effort: "low" } }),
		).toMatch(/provider/);
		expect(
			parseRule({ ...issueRule, engine: { provider: "openai", model: "m", effort: "max" } }),
		).toMatch(/effort/);
		expect(parseRule({ ...issueRule, name: 42 })).toMatch(/name/);
		expect(parseRule({ ...issueRule, name: "Bell\u0007" })).toMatch(/name/);
		expect(parseRule({ ...issueRule, trigger: undefined })).toBe("A rule needs a trigger");
		expect(parseRule({ ...issueRule, trigger: "issue_labeled" })).toBe("A rule needs a trigger");
		expect(parseRule({ ...issueRule, engine: "openai" })).toBe("The engine must be an object");
		expect(parseRule({ ...issueRule, engine: { provider: "openai", model: " ", effort: "low" } })).toBe(
			"The engine has no valid model",
		);
	});

	it("checks a CI rule's branch as a branch name", () => {
		const ci = { name: "CI", trigger: { type: "ci_failed", branch: "release/2.0" } };
		expect((parseRule(ci) as AutomationRule).trigger).toEqual({ type: "ci_failed", branch: "release/2.0" });
		expect((parseRule({ ...ci, trigger: { type: "ci_failed" } }) as AutomationRule).trigger).toEqual({
			type: "ci_failed",
		});
		for (const branch of ["../main", "main..x", "a b", "-x;rm", "/main", "main/"]) {
			expect(parseRule({ ...ci, trigger: { type: "ci_failed", branch } })).toMatch(/branch/);
		}
	});

	it("keeps a PR rule's review a draft, with no card kind or engine", () => {
		const pr = {
			name: "Others' PRs",
			trigger: { type: "pr_opened", base: "develop" },
			draft: false,
			kind: "bug_fix",
			engine: { provider: "anthropic", model: "m", effort: "high" },
		};
		const rule = parseRule(pr) as AutomationRule;
		expect(rule.trigger).toEqual({ type: "pr_opened", base: "develop" });
		// The review is never posted by a rule, whatever the renderer sent.
		expect(rule.draft).toBe(true);
		expect(rule.kind).toBeUndefined();
		expect(rule.engine).toBeUndefined();
		expect((parseRule({ ...pr, trigger: { type: "pr_opened", base: "" } }) as AutomationRule).trigger).toEqual({
			type: "pr_opened",
		});
		for (const base of ["../main", "a b", "x&state=closed", 7]) {
			expect(parseRule({ ...pr, trigger: { type: "pr_opened", base } })).toMatch(/branch/);
		}
	});

	it("checks a schedule's time, days and card text", () => {
		const schedule = {
			name: "Weekly audit",
			trigger: { type: "schedule", time: "08:30", days: [5, 1, 1], title: "Audit", prompt: "Check deps" },
		};
		expect((parseRule(schedule) as AutomationRule).trigger).toEqual({
			type: "schedule",
			time: "08:30",
			days: [1, 5],
			title: "Audit",
			prompt: "Check deps",
		});
		const bad = (trigger: object) => parseRule({ ...schedule, trigger: { ...schedule.trigger, ...trigger } });
		expect(bad({ time: "24:00" })).toMatch(/time/);
		expect(bad({ days: [] })).toMatch(/day/);
		expect(bad({ days: [7] })).toMatch(/day/);
		expect(bad({ title: "" })).toMatch(/title/);
		expect(bad({ prompt: "" })).toMatch(/description/);
	});

	it("takes a cron expression instead of a time and days, in its normal spelling", () => {
		const cron = {
			name: "Nightly",
			trigger: { type: "schedule", cron: " 0  22 * * * ", title: "Scan", prompt: "Scan deps" },
		};
		expect((parseRule(cron) as AutomationRule).trigger).toEqual({
			type: "schedule",
			cron: "0 22 * * *",
			title: "Scan",
			prompt: "Scan deps",
		});
		const bad = (trigger: object) => parseRule({ ...cron, trigger: { ...cron.trigger, ...trigger } });
		expect(bad({ cron: "61 * * * *" })).toMatch(/cron expression/);
		expect(bad({ cron: "rm -rf /" })).toMatch(/cron expression/);
		expect(bad({ time: "08:00" })).toMatch(/either a cron expression or a time/);
		expect(bad({ days: [1] })).toMatch(/either a cron expression or a time/);
		// An empty expression is no expression: the time and days are read.
		expect(bad({ cron: "", time: "08:00", days: [1] })).toMatchObject({
			trigger: { type: "schedule", time: "08:00", days: [1] },
		});
		expect(bad({ cron: null })).toMatch(/time/);
	});

	it("checks a chain's cards: a list of titles and descriptions, ten cards at most", () => {
		const step = { title: "Test", prompt: "Run the tests" };
		const chained = (chain: unknown) =>
			parseRule({
				name: "Pipeline",
				trigger: { type: "schedule", cron: "0 3 * * 1", title: "Lint", prompt: "Lint it", chain },
			});
		expect((chained([step]) as AutomationRule).trigger).toMatchObject({ chain: [step] });
		// No cards after the first: no chain at all.
		expect((chained([]) as AutomationRule).trigger).not.toHaveProperty("chain");
		expect((chained(null) as AutomationRule).trigger).not.toHaveProperty("chain");
		expect(chained("Test")).toMatch(/list of cards/);
		expect(chained(Array(MAX_CHAIN_STEPS + 1).fill(step))).toMatch(/at most 10 cards/);
		expect((chained(Array(MAX_CHAIN_STEPS).fill(step)) as AutomationRule).trigger).toMatchObject({
			chain: Array(MAX_CHAIN_STEPS).fill(step),
		});
		expect(chained([{ title: "", prompt: "x" }])).toMatch(/needs a title/);
		expect(chained([{ title: "a\nb", prompt: "x" }])).toMatch(/needs a title/);
		expect(chained([null])).toMatch(/needs a title/);
		expect(chained([{ title: "Test" }])).toMatch(/needs a description/);
	});

	it("reads a production incident rule: the inbox alone, or a Sentry project", () => {
		const inbox = parseRule({ name: "Prod", trigger: { type: "prod_incident" } }) as AutomationRule;
		expect(inbox.trigger).toEqual({ type: "prod_incident" });
		// An incident is a bug: the card writes the failing test first.
		expect(inbox.kind).toBe("bug_fix");
		const sentry = parseRule({
			name: "Prod",
			kind: "hotfix",
			trigger: { type: "prod_incident", org: "acme", project: "shop-api", host: "" },
		}) as AutomationRule;
		expect(sentry.trigger).toEqual({ type: "prod_incident", org: "acme", project: "shop-api" });
		expect(sentry.kind).toBe("hotfix");
		const bad = (trigger: object) =>
			parseRule({ name: "Prod", trigger: { type: "prod_incident", ...trigger } });
		expect(bad({ org: "acme" })).toMatch(/project/);
		expect(bad({ org: "Acme Inc", project: "api" })).toMatch(/organisation/);
		expect(bad({ org: "acme", project: "../api" })).toMatch(/project/);
		expect(bad({ host: "sentry.acme.test" })).toMatch(/needs an organisation/);
		// A host, never a URL: the scheme is always HTTPS.
		expect(bad({ org: "acme", project: "api", host: "http://evil.test" })).toMatch(/host/);
		expect(bad({ org: "acme", project: "api", host: "10.0.0.1" })).toMatch(/host/);
		expect(
			(bad({ org: "acme", project: "api", host: "sentry.acme.test" }) as AutomationRule).trigger,
		).toEqual({ type: "prod_incident", org: "acme", project: "api", host: "sentry.acme.test" });
	});

	it("keeps a saved rule's identity and age, and its trigger type", () => {
		const first = parseRule(issueRule, undefined, NOW) as AutomationRule;
		const later = new Date("2026-11-01T00:00:00.000Z");
		const edited = parseRule({ ...issueRule, name: "Renamed" }, first, later) as AutomationRule;
		expect(edited.id).toBe(first.id);
		// Moving createdAt would make issues labelled in between new events.
		expect(edited.createdAt).toBe(first.createdAt);
		expect(parseRule({ name: "x", trigger: { type: "ci_failed" } }, first)).toMatch(/trigger type/);
	});
});

describe("parseStoredRule", () => {
	it("reads back a stored rule and drops a tampered one", () => {
		const rule = parseRule(issueRule, undefined, NOW) as AutomationRule;
		expect(parseStoredRule(JSON.parse(JSON.stringify(rule)))).toEqual(rule);
		expect(parseStoredRule({ ...rule, id: "../../x" })).toBeNull();
		expect(parseStoredRule({ ...rule, createdAt: "yesterday" })).toBeNull();
		expect(parseStoredRule({ ...rule, trigger: { type: "shell", command: "rm" } })).toBeNull();
		expect(parseStoredRule(null)).toBeNull();
		expect(parseStoredRule("rule")).toBeNull();
	});
});
