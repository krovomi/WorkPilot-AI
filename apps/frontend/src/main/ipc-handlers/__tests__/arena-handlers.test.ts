/**
 * The Arena IPC handlers: starting a battle, running each contestant, the
 * votes, the analytics and the history.
 *
 * Replaced seams: the model call (`runOneShotLLM`, its own tests:
 * oneshot-llm tests), which answers per contestant as a script says, and the
 * log. Battles and votes are real files under a temporary user data folder.
 * The legacy archive and the refused vote have their own tests
 * (arena-storage.test.ts, arena-vote.test.ts).
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Options = {
	prompt: string;
	systemPrompt: string;
	provider: string;
	model: string;
	requireProvider: boolean;
	projectDir?: string;
	timeoutMs: number;
	onDelta: (chunk: string) => void;
	onUsage: (usage: { inputTokens: number; outputTokens: number; costUsd?: number }) => void;
	onFailure: (reason: string) => void;
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	userData: "",
	calls: [] as Options[],
	models: {} as Record<string, (options: Options) => Promise<string | null>>,
}));

vi.mock("electron", () => ({
	app: { getPath: () => state.userData },
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));
vi.mock("../../app-logger", () => ({ appLog: { info: () => undefined, warn: () => undefined, error: () => undefined } }));
vi.mock("../../oneshot-llm", () => ({
	runOneShotLLM: async (options: Options) => {
		state.calls.push(options);
		const model = state.models[`${options.provider}:${options.model}`];
		return model ? model(options) : null;
	},
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerArenaHandlers } from "../arena-handlers";

let sent: unknown[][];
let window: null | { isDestroyed: () => boolean; webContents: { send: (...args: unknown[]) => void } };

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return Promise.resolve(handler({}, ...args)) as Promise<Record<string, unknown>>;
}

const arenaDir = () => path.join(state.userData, "arena-mode");
const readJson = (name: string) => JSON.parse(readFileSync(path.join(arenaDir(), name), "utf-8"));
const sentOn = (channel: string) => sent.filter(([c]) => c === channel).map(([, payload]) => payload);
const contender = (provider: string, model: string, extra: Record<string, unknown> = {}) => ({
	id: `${provider}:${model}`,
	provider,
	model,
	...extra,
});

async function battle(request: Record<string, unknown>) {
	const started = await call(IPC_CHANNELS.ARENA_START_BATTLE, { taskType: "coding", prompt: "  Add a cache  ", ...request });
	expect(started.success).toBe(true);
	await vi.waitFor(() => expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_COMPLETE)).toHaveLength(1));
	return started.data as { id: string; participants: { label: string }[] };
}

beforeEach(() => {
	state.userData = mkdtempSync(path.join(tmpdir(), "arena-handlers-"));
	state.handlers.clear();
	state.calls = [];
	state.models = {};
	sent = [];
	window = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => sent.push(args) } };
	registerArenaHandlers(() => window as never);
});

afterEach(() => {
	rmSync(state.userData, { recursive: true, force: true });
});

describe("ARENA_START_BATTLE", () => {
	it.each([
		["no request", undefined, "At least 2 models are required for a battle"],
		["one model", { contenders: [contender("openai", "gpt")] }, "At least 2 models are required for a battle"],
		[
			"a model without provider",
			{ contenders: [contender("openai", "gpt"), { model: "x" }] },
			"Each contender must name a provider and a model",
		],
		[
			"a blank model",
			{ contenders: [contender("openai", "gpt"), contender("ollama", " ")] },
			"Each contender must name a provider and a model",
		],
		["an empty entry", { contenders: [contender("openai", "gpt"), null] }, "Each contender must name a provider and a model"],
		[
			"the same model twice",
			{ contenders: [contender("openai", "gpt"), { provider: "openai", model: "gpt" }] },
			"The same model cannot enter a battle twice",
		],
		[
			"no prompt",
			{ contenders: [contender("openai", "gpt"), contender("ollama", "llama")], prompt: "  " },
			"A prompt is required",
		],
	])("refuses %s", async (_label, request, error) => {
		expect(await call(IPC_CHANNELS.ARENA_START_BATTLE, request)).toEqual({ success: false, error });
		expect(state.calls).toEqual([]);
	});

	it("reports a prompt that is not text", async () => {
		const result = await call(IPC_CHANNELS.ARENA_START_BATTLE, {
			contenders: [contender("openai", "gpt"), contender("ollama", "llama")],
			prompt: 42,
		});
		expect(result.success).toBe(false);
		expect(result.error).toEqual(expect.any(String));
	});

	it("runs every contestant on the same prompt and records the battle for the vote", async () => {
		state.models = {
			"openai:gpt": async (o) => {
				o.onDelta("Hel");
				o.onDelta("lo");
				o.onUsage({ inputTokens: 10, outputTokens: 5, costUsd: 0.01 });
				return "Hello";
			},
			"ollama:llama": async () => "A longer local answer",
		};
		const started = await battle({
			projectPath: "/work/project",
			contenders: [
				contender("openai", "gpt", { providerLabel: "OpenAI", modelLabel: "GPT" }),
				{ provider: "ollama", model: "llama" },
			],
		});
		expect(started).toMatchObject({
			taskType: "coding",
			prompt: "Add a cache",
			status: "running",
			revealed: false,
			participants: [
				{ label: "A", contenderId: "openai:gpt", providerLabel: "OpenAI", modelName: "GPT", status: "waiting" },
				{ label: "B", contenderId: "ollama:llama", providerLabel: "ollama", modelName: "llama" },
			],
		});
		expect(state.calls.map((o) => [o.provider, o.model, o.prompt, o.requireProvider, o.projectDir])).toEqual([
			["openai", "gpt", "  Add a cache  ", true, "/work/project"],
			["ollama", "llama", "  Add a cache  ", true, "/work/project"],
		]);
		expect(new Set(state.calls.map((o) => o.systemPrompt)).size).toBe(1);
		expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_PROGRESS)).toEqual([
			{ battleId: started.id, label: "A", chunk: "Hel" },
			{ battleId: started.id, label: "A", chunk: "lo" },
		]);
		expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_RESULT)).toEqual([
			expect.objectContaining({ label: "A", output: "Hello", tokensUsed: 15, costUsd: 0.01, usageEstimated: false }),
			expect.objectContaining({ label: "B", output: "A longer local answer", tokensUsed: 6, usageEstimated: true }),
		]);
		const [stored] = readJson("battles.json");
		expect(stored).toMatchObject({ id: started.id, status: "voting", completedAt: expect.any(Number) });
		expect(stored.participants.map((p: { status: string }) => p.status)).toEqual(["completed", "completed"]);
	});

	it("keeps four contestants at most, and the streamed text of one that returns nothing more", async () => {
		state.models = {
			"p:1": async (o) => {
				o.onDelta("streamed");
				return null;
			},
		};
		const started = await battle({
			taskType: "review",
			contenders: ["1", "2", "3", "4", "5"].map((m) => contender("p", m)),
		});
		expect(started.participants.map((p) => p.label)).toEqual(["A", "B", "C", "D"]);
		expect(state.calls).toHaveLength(4);
		const complete = sentOn(IPC_CHANNELS.ARENA_BATTLE_COMPLETE)[0] as {
			participants: { label: string; status: string; output: string; error?: string }[];
		};
		expect(complete.participants.map((p) => [p.label, p.status, p.output, p.error])).toEqual([
			["A", "completed", "streamed", undefined],
			["B", "error", "", "No response from the provider"],
			["C", "error", "", "No response from the provider"],
			["D", "error", "", "No response from the provider"],
		]);
	});

	it("records why a contestant failed or crashed", async () => {
		state.models = {
			"a:1": async (o) => {
				o.onFailure("quota exceeded");
				return null;
			},
			"b:1": async () => {
				throw new Error("socket hang up");
			},
			"c:1": async () => {
				throw "odd";
			},
		};
		await battle({ contenders: [contender("a", "1"), contender("b", "1"), contender("c", "1")] });
		expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_RESULT)).toEqual([
			expect.objectContaining({ label: "A", error: "quota exceeded" }),
			expect.objectContaining({ label: "B", error: "socket hang up", durationMs: 0 }),
			expect.objectContaining({ label: "C", error: "Unexpected failure" }),
		]);
		const [stored] = readJson("battles.json");
		expect(stored.participants.map((p: { status: string }) => p.status)).toEqual(["error", "error", "error"]);
	});

	it("runs without a window, or with a closed one", async () => {
		state.models = { "a:1": async () => "x", "b:1": async () => "y" };
		window = null;
		await call(IPC_CHANNELS.ARENA_START_BATTLE, { taskType: "test", prompt: "p", contenders: [contender("a", "1"), contender("b", "1")] });
		await vi.waitFor(() => expect(readJson("battles.json")).toHaveLength(1));
		window = { isDestroyed: () => true, webContents: { send: (...args: unknown[]) => sent.push(args) } };
		await call(IPC_CHANNELS.ARENA_START_BATTLE, { taskType: "test", prompt: "p", contenders: [contender("a", "1"), contender("b", "1")] });
		await vi.waitFor(() => expect(readJson("battles.json")).toHaveLength(2));
		expect(sent).toEqual([]);
	});

	it("tells the window when the battle cannot be recorded", async () => {
		state.models = { "a:1": async () => "x", "b:1": async () => "y" };
		writeFileSync(path.join(state.userData, "arena-mode"), "a file where the folder goes");
		const started = await call(IPC_CHANNELS.ARENA_START_BATTLE, {
			taskType: "spec",
			prompt: "p",
			contenders: [contender("a", "1"), contender("b", "1")],
		});
		await vi.waitFor(() => expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_ERROR)).toHaveLength(1));
		expect(sentOn(IPC_CHANNELS.ARENA_BATTLE_ERROR)[0]).toEqual({
			battleId: (started.data as { id: string }).id,
			error: expect.stringMatching(/EEXIST|ENOTDIR/),
		});

		window = { isDestroyed: () => true, webContents: { send: (...args: unknown[]) => sent.push(args) } };
		sent = [];
		await call(IPC_CHANNELS.ARENA_START_BATTLE, { taskType: "spec", prompt: "p", contenders: [contender("a", "1"), contender("b", "1")] });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sent).toEqual([]);
	});
});

describe("votes and history", () => {
	const stored = (id: string, extra: Record<string, unknown> = {}) => ({
		id,
		taskType: "coding",
		prompt: "p",
		status: "voting",
		revealed: false,
		createdAt: 1,
		participants: [
			{ label: "A", contenderId: "a:1", status: "completed", durationMs: 1 },
			{ label: "B", contenderId: "b:1", status: "completed", durationMs: 1 },
		],
		...extra,
	});
	const vote = (battleId: string, winnerLabel = "A") => ({
		battleId,
		winnerLabel,
		winnerContenderId: "a:1",
		votedAt: 5,
	});

	it("completes the battle a vote names, and keeps a vote for one it does not know", async () => {
		mkdirSync(arenaDir());
		writeFileSync(path.join(arenaDir(), "battles.json"), JSON.stringify([stored("b1"), stored("b2")]));
		expect(await call(IPC_CHANNELS.ARENA_VOTE, vote("b1"))).toEqual({ success: true });
		expect(await call(IPC_CHANNELS.ARENA_VOTE, vote("gone"))).toEqual({ success: true });
		const battles = readJson("battles.json");
		expect(battles[0]).toMatchObject({ id: "b1", status: "completed", winnerLabel: "A", votedAt: 5, revealed: true });
		expect(battles[1]).toMatchObject({ id: "b2", status: "voting" });
		expect(readJson("votes.json").map((v: { battleId: string }) => v.battleId)).toEqual(["gone", "b1"]);
	});

	it("reads the history, an unreadable file as none, and clears it", async () => {
		expect(await call(IPC_CHANNELS.ARENA_GET_BATTLES)).toEqual({ success: true, data: [] });
		writeFileSync(path.join(arenaDir(), "battles.json"), JSON.stringify({ not: "a list" }));
		writeFileSync(path.join(arenaDir(), "votes.json"), JSON.stringify("nope"));
		expect(await call(IPC_CHANNELS.ARENA_GET_BATTLES)).toEqual({ success: true, data: [] });
		expect((await call(IPC_CHANNELS.ARENA_GET_ANALYTICS)).data).toMatchObject({ totalBattles: 0, totalVotes: 0 });

		writeFileSync(path.join(arenaDir(), "battles.json"), JSON.stringify([stored("b1")]));
		expect((await call(IPC_CHANNELS.ARENA_GET_BATTLES)).data).toEqual([stored("b1")]);
		expect(await call(IPC_CHANNELS.ARENA_CLEAR_HISTORY)).toEqual({ success: true });
		expect(readJson("battles.json")).toEqual([]);
		expect(readJson("votes.json")).toEqual([]);
	});

	it("keeps the last 100 battles", async () => {
		mkdirSync(arenaDir());
		const many = Array.from({ length: 120 }, (_, i) => stored(`b${i}`));
		writeFileSync(path.join(arenaDir(), "battles.json"), JSON.stringify(many));
		await call(IPC_CHANNELS.ARENA_VOTE, vote("b0"));
		expect(readJson("battles.json")).toHaveLength(100);
	});

	it("moves votes from before real models aside", async () => {
		mkdirSync(arenaDir());
		writeFileSync(path.join(arenaDir(), "votes.json"), JSON.stringify([{ battleId: "old" }, vote("b1")]));
		expect((await call(IPC_CHANNELS.ARENA_GET_ANALYTICS)).data).toMatchObject({ totalVotes: 1 });
		expect(readJson("votes.pre-real-models.json")).toEqual([{ battleId: "old" }, vote("b1")]);
		expect(readJson("votes.json")).toEqual([]);
	});

	it("reports storage it cannot use on every channel", async () => {
		writeFileSync(path.join(state.userData, "arena-mode"), "a file where the folder goes");
		for (const channel of [
			IPC_CHANNELS.ARENA_VOTE,
			IPC_CHANNELS.ARENA_GET_BATTLES,
			IPC_CHANNELS.ARENA_GET_ANALYTICS,
			IPC_CHANNELS.ARENA_CLEAR_HISTORY,
		]) {
			const result = await call(channel, vote("b1"));
			expect(result.success).toBe(false);
			expect(result.error).toMatch(/EEXIST|ENOTDIR/);
		}
	});
});

describe("ARENA_GET_ANALYTICS", () => {
	type P = { label: string; contenderId: string; costUsd?: number; durationMs: number };
	const p = (label: string, contenderId: string, costUsd?: number, durationMs = 100): P => ({
		label,
		contenderId,
		costUsd,
		durationMs,
		...{ modelName: contenderId, model: contenderId, provider: contenderId.split(":")[0], providerLabel: "P" },
	});
	const done = (taskType: string, winnerLabel: string | undefined, participants: P[], status = "completed") => ({
		id: `${taskType}-${Math.random()}`,
		taskType,
		status,
		winnerLabel,
		participants,
	});

	it("ranks models by win rate and recommends one per task type once it has won twice", async () => {
		const battles = [
			// coding: a wins 10 of 10, b loses all; high confidence
			...Array.from({ length: 10 }, () => done("coding", "A", [p("A", "a:1", 0.02, 100), p("B", "b:1", undefined, 300)])),
			// review: b wins 3 of 5; medium confidence
			...[true, true, true, false, false].map((bWins) =>
				done("review", bWins ? "B" : "A", [p("A", "a:1", 0.01), p("B", "b:1", 0.03)]),
			),
			// test: b wins twice; low confidence
			done("test", "B", [p("A", "a:1"), p("B", "b:1")]),
			done("test", "B", [p("A", "a:1"), p("B", "b:1")]),
			// planning: one battle only, nothing to recommend
			done("planning", "A", [p("A", "a:1"), p("B", "b:1")]),
			// not counted: no vote yet, or not completed
			done("spec", undefined, [p("A", "a:1"), p("B", "b:1")]),
			done("spec", "A", [p("A", "a:1"), p("B", "b:1")], "voting"),
			// a model with no cost reported anywhere
			done("insights", "A", [p("A", "c:1"), p("B", "b:1")]),
		];
		mkdirSync(arenaDir());
		writeFileSync(path.join(arenaDir(), "battles.json"), JSON.stringify(battles));
		writeFileSync(path.join(arenaDir(), "votes.json"), JSON.stringify([{ battleId: "x", winnerContenderId: "a:1" }]));

		const analytics = (await call(IPC_CHANNELS.ARENA_GET_ANALYTICS)).data as {
			totalBattles: number;
			totalVotes: number;
			byModel: {
				contenderId: string;
				wins: number;
				total: number;
				winRate: number;
				avgCostPerBattle?: number;
				avgDurationMs: number;
				byTaskType: Record<string, { wins: number; total: number; avgCostUsd?: number; costSamples: number }>;
			}[];
			autoRoutingRecommendations: Record<string, { contenderId: string; confidence: string; winRate: number }>;
		};
		expect(analytics.totalBattles).toBe(21);
		expect(analytics.totalVotes).toBe(1);
		expect(analytics.byModel.map((m) => [m.contenderId, m.wins, m.total])).toEqual([
			["c:1", 1, 1],
			["a:1", 13, 18],
			["b:1", 5, 19],
		]);
		const [c, a, b] = analytics.byModel;
		expect(c.avgCostPerBattle).toBeUndefined();
		expect(a.avgCostPerBattle).toBeCloseTo((10 * 0.02 + 5 * 0.01) / 15);
		expect(a.byTaskType.coding).toMatchObject({ wins: 10, total: 10, costSamples: 10 });
		expect(a.byTaskType.coding.avgCostUsd).toBeCloseTo(0.02);
		expect(b.byTaskType.test).toMatchObject({ costSamples: 0 });
		expect(b.byTaskType.test.avgCostUsd).toBeUndefined();
		expect(b.avgDurationMs).toBeCloseTo((10 * 300 + 9 * 100) / 19);
		expect(analytics.autoRoutingRecommendations).toEqual({
			coding: expect.objectContaining({ contenderId: "a:1", confidence: "high", winRate: 1 }),
			review: expect.objectContaining({ contenderId: "b:1", confidence: "medium", winRate: 0.6 }),
			test: expect.objectContaining({ contenderId: "b:1", confidence: "low", winRate: 1 }),
		});
	});
});
