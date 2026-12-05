/**
 * An automation rule goes into its edit form and back unchanged, for every
 * trigger type (the Automations panel and Settings › Planner share them).
 */
import { describe, expect, it } from "vitest";
import type { AutomationRule, AutomationTrigger } from "../../../../../shared/types";
import { draftOf, emptyDraft, ruleInput } from "../automation-draft";

const rule = (trigger: AutomationTrigger, extra: Partial<AutomationRule> = {}): AutomationRule => ({
	id: "r-1",
	name: "Rule",
	enabled: true,
	trigger,
	draft: true,
	dailyCap: 2,
	createdAt: "2026-12-01T00:00:00.000Z",
	...extra,
});

const roundTrip = (value: AutomationRule) => ruleInput(draftOf(value));

describe("automation drafts", () => {
	it.each<[string, AutomationTrigger, Record<string, unknown>]>([
		["a label", { type: "issue_labeled", label: "bot" }, { type: "issue_labeled", label: "bot" }],
		["a CI branch", { type: "ci_failed", branch: "main" }, { type: "ci_failed", branch: "main" }],
		["the main branch", { type: "ci_failed" }, { type: "ci_failed", branch: "" }],
		["a PR base", { type: "pr_opened", base: "develop" }, { type: "pr_opened", base: "develop" }],
		["any PR base", { type: "pr_opened" }, { type: "pr_opened", base: "" }],
		[
			"a Sentry project",
			{ type: "prod_incident", org: " acme ", project: "web", host: "sentry.acme.dev" },
			{ type: "prod_incident", org: "acme", project: "web", host: "sentry.acme.dev" },
		],
		["the incident inbox", { type: "prod_incident" }, { type: "prod_incident", org: "", project: "", host: "" }],
		[
			"days and a time",
			{ type: "schedule", time: "08:30", days: [1, 3], title: "T", prompt: "P" },
			{ type: "schedule", time: "08:30", days: [1, 3], title: "T", prompt: "P" },
		],
		[
			"a cron and a chain",
			{ type: "schedule", cron: "0 9 * * *", title: "T", prompt: "P", chain: [{ title: "U", prompt: "Q" }] },
			{ type: "schedule", cron: "0 9 * * *", title: "T", prompt: "P", chain: [{ title: "U", prompt: "Q" }] },
		],
	])("keeps %s", (_name, trigger, expected) => {
		expect(roundTrip(rule(trigger)).trigger).toEqual(expected);
	});

	it("keeps the kind and the engine, and leaves them out when unset", () => {
		const engine = { provider: "claude", model: "opus", effort: "high" } as const;
		expect(roundTrip(rule({ type: "issue_labeled", label: "x" }, { kind: "bug_fix", engine }))).toEqual({
			id: "r-1",
			name: "Rule",
			enabled: true,
			trigger: { type: "issue_labeled", label: "x" },
			kind: "bug_fix",
			engine,
			draft: true,
			dailyCap: 2,
		});
		const fresh = ruleInput({ ...emptyDraft(), name: "New" });
		expect(fresh).not.toHaveProperty("id");
		expect(fresh).not.toHaveProperty("kind");
		expect(fresh).not.toHaveProperty("engine");
	});
});
