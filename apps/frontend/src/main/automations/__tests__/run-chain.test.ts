/**
 * A scheduled rule with a chain creates its cards together, each waiting for
 * the previous one; a rule that is not a draft starts the next card once the
 * previous is done; a new chain waits until the last one is finished; and a
 * clock pass reads only the scheduled rules.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AutomationRule, ChainStepState, Project } from "../../../shared/types";
import { createAutomationCard, issueNumbersOnBoard } from "../cards";
import { parseRule } from "../rules";
import { chainOpen, nextChainStep, type RunDeps, runProjectAutomations } from "../run";
import { scheduleEvents } from "../sources";
import { readLedger, writeRules } from "../store";

let root: string;
let project: Project;
let now: Date;
let states: Map<string, ChainStepState>;
let started: string[];
let resumed: string[];
let resumeFails: string | null;
let reads: string[];

function deps(overrides: Partial<RunDeps> = {}): RunDeps {
	return {
		now: () => now,
		readSource: async (_project, rule) => {
			reads.push(rule.trigger.type);
			return rule.trigger.type === "schedule"
				? scheduleEvents({ ...rule, trigger: rule.trigger }, now)
				: { events: [], ignored: [] };
		},
		createCard: createAutomationCard,
		startCard: (_project, card) => {
			started.push(card.specId);
		},
		cardState: (_project, specId) => states.get(specId) ?? "missing",
		startWaitingCard: async (_project, specId) => {
			if (resumeFails) throw new Error(resumeFails);
			resumed.push(specId);
		},
		isCardOpen: () => false,
		issueNumbersOnBoard,
		hasPRReview: async () => false,
		startPRReview: async () => undefined,
		...overrides,
	};
}

function pipeline(draft: boolean, extra: object = {}): AutomationRule {
	const rule = parseRule(
		{
			name: "Pipeline",
			draft,
			trigger: {
				type: "schedule",
				cron: "0 9 * * *",
				title: "Lint",
				prompt: "Lint the code",
				chain: [
					{ title: "Test", prompt: "Run the tests" },
					{ title: "Build", prompt: "Build it" },
				],
			},
			...extra,
		},
		undefined,
		new Date("2026-10-01T00:00:00Z"),
	) as AutomationRule;
	return rule;
}

function metadata(specId: string) {
	return JSON.parse(
		readFileSync(path.join(root, ".workpilot", "specs", specId, "task_metadata.json"), "utf-8"),
	);
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "automations-chain-"));
	project = { id: "p1", name: "p", path: root, autoBuildPath: ".workpilot", settings: {} } as unknown as Project;
	now = new Date(2026, 9, 26, 10, 0);
	states = new Map();
	started = [];
	resumed = [];
	resumeFails = null;
	reads = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a chain of cards", () => {
	it("creates its cards together, each waiting for the previous one", async () => {
		const rule = pipeline(true);
		writeRules(project, [rule]);
		expect(await runProjectAutomations(project, deps())).toEqual({ created: 1, reviews: 0, errors: 0 });

		const chain = readLedger(project).chains[rule.id];
		expect(chain.titles).toEqual(["Lint", "Test", "Build"]);
		expect(chain.key).toBe(`schedule:${rule.id}:2026-10-26T09:00`);
		const [lint, test, build] = chain.specIds;
		expect(metadata(lint)).toMatchObject({ automation: { chainStep: 1, chainTotal: 3 } });
		expect(metadata(lint).blockedBy).toBeUndefined();
		expect(metadata(test)).toMatchObject({ blockedBy: [lint], automation: { chainStep: 2, chainTotal: 3 } });
		expect(metadata(build)).toMatchObject({ blockedBy: [test], automation: { chainStep: 3, chainTotal: 3 } });
		// A draft chain waits for a click, card after card.
		expect(started).toEqual([]);
		states.set(lint, "done");
		states.set(test, "waiting");
		await runProjectAutomations(project, deps());
		expect(resumed).toEqual([]);
	});

	it("starts the first card, then each next one once the previous is done", async () => {
		writeRules(project, [pipeline(false)]);
		await runProjectAutomations(project, deps());
		const [lint, test, build] = Object.values(readLedger(project).chains)[0].specIds;
		expect(started).toEqual([lint]);

		states.set(lint, "running");
		states.set(test, "waiting");
		states.set(build, "waiting");
		await runProjectAutomations(project, deps());
		expect(resumed).toEqual([]);

		states.set(lint, "done");
		await runProjectAutomations(project, deps());
		expect(resumed).toEqual([test]);
		const log = readLedger(project).activity.at(-1);
		expect(log).toMatchObject({ outcome: "started", subject: "Test (2/3)", specId: test });

		states.set(test, "done");
		await runProjectAutomations(project, deps());
		expect(resumed).toEqual([test, build]);
	});

	it("says once that the next card could not start, and tries again", async () => {
		writeRules(project, [pipeline(false)]);
		await runProjectAutomations(project, deps());
		const [lint, test] = Object.values(readLedger(project).chains)[0].specIds;
		states.set(lint, "done");
		states.set(test, "waiting");
		resumeFails = "no window";

		expect((await runProjectAutomations(project, deps())).errors).toBe(1);
		expect((await runProjectAutomations(project, deps())).errors).toBe(1);
		const errors = readLedger(project).activity.filter((entry) => entry.outcome === "error");
		expect(errors).toEqual([
			expect.objectContaining({ reason: "not_started", subject: "Test (2/3)", detail: "no window" }),
		]);

		resumeFails = null;
		await runProjectAutomations(project, deps());
		expect(resumed).toEqual([test]);
	});

	it("makes no second chain while the previous one has cards to finish", async () => {
		writeRules(project, [pipeline(true)]);
		await runProjectAutomations(project, deps());
		const first = Object.values(readLedger(project).chains)[0];
		for (const id of first.specIds) states.set(id, "waiting");

		now = new Date(2026, 9, 27, 10, 0);
		expect((await runProjectAutomations(project, deps())).created).toBe(0);
		expect(readLedger(project).activity.at(-1)).toMatchObject({
			outcome: "duplicate",
			reason: "chain_open",
			subject: "2026-10-27 09:00",
		});

		// Done (or gone), the old chain makes room for the next day's.
		for (const id of first.specIds) states.set(id, "done");
		now = new Date(2026, 9, 28, 10, 0);
		expect((await runProjectAutomations(project, deps())).created).toBe(1);
		expect(Object.values(readLedger(project).chains)[0].specIds).not.toEqual(first.specIds);
	});

	it("stops the chain at a card that could not be written, keeping the ones made", async () => {
		writeRules(project, [pipeline(true)]);
		let calls = 0;
		const summary = await runProjectAutomations(
			project,
			deps({
				createCard: async (...args) => {
					calls += 1;
					if (calls === 2) throw new Error("disk full");
					return createAutomationCard(...args);
				},
			}),
		);
		expect(summary).toEqual({ created: 1, reviews: 0, errors: 1 });
		const chain = Object.values(readLedger(project).chains)[0];
		expect(chain.titles).toEqual(["Lint"]);
		expect(readLedger(project).activity).toContainEqual(
			expect.objectContaining({ outcome: "error", reason: "card_failed", subject: "Test (2/3)" }),
		);
	});

	it("does not chain a card the first one could not be written for", async () => {
		writeRules(project, [pipeline(true)]);
		const summary = await runProjectAutomations(
			project,
			deps({
				createCard: async () => {
					throw new Error("disk full");
				},
			}),
		);
		expect(summary.errors).toBe(1);
		expect(readLedger(project).chains).toEqual({});
	});
});

describe("chain helpers", () => {
	const chain = { at: "x", key: "k", specIds: ["a", "b", "c"], titles: ["A", "B", "C"] };
	const with_ = (entries: Record<string, ChainStepState>) => ({
		cardState: (_p: Project, id: string) => entries[id] ?? "missing",
	});

	it("knows when a chain still has a card to finish", () => {
		expect(chainOpen(project, undefined, with_({}))).toBe(false);
		expect(chainOpen(project, chain, with_({ a: "done", b: "running" }))).toBe(true);
		expect(chainOpen(project, chain, with_({ a: "done", b: "done", c: "waiting" }))).toBe(true);
		expect(chainOpen(project, chain, with_({ a: "done", b: "missing", c: "done" }))).toBe(false);
	});

	it("names the card to start: a waiting one right after a done one", () => {
		expect(nextChainStep(project, chain, with_({ a: "running", b: "waiting" }))).toBe(-1);
		expect(nextChainStep(project, chain, with_({ a: "done", b: "waiting" }))).toBe(1);
		expect(nextChainStep(project, chain, with_({ a: "done", b: "done", c: "waiting" }))).toBe(2);
		// A gone card stops the chain there.
		expect(nextChainStep(project, chain, with_({ a: "missing", b: "waiting" }))).toBe(-1);
	});
});

describe("the clock's pass", () => {
	it("reads only the scheduled rules", async () => {
		const issues = parseRule({ name: "Issues", trigger: { type: "issue_labeled", label: "wp" } }) as AutomationRule;
		writeRules(project, [issues, pipeline(true)]);
		await runProjectAutomations(project, deps(), "schedule");
		expect(reads).toEqual(["schedule"]);
		await runProjectAutomations(project, deps());
		expect(reads).toEqual(["schedule", "issue_labeled", "schedule"]);
	});
});
