/**
 * Phase 3.5 channels added since 1.5.0 (phase35-features-handlers.ts): the
 * project's agent health, its domain agent, the cognitive context of a
 * project, and the pair room's AI partner, each checked before it reaches the
 * backend or a model.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
	},
}));
const backendFetch = vi.fn();
vi.mock("../_backend-fetch", () => ({
	backendFetch: (...args: unknown[]) => backendFetch(...args),
	getBackendUrl: () => "http://127.0.0.1:9000",
}));
const runOneShotLLM = vi.fn();
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: (...args: unknown[]) => runOneShotLLM(...args) }));
const pageSettings = vi.hoisted(() => ({ value: { provider: "", model: "" } }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => pageSettings.value }));
const askPairPartner = vi.fn();
vi.mock("../../pair-ai-partner", () => ({
	PAIR_AI_USER_ID: "pair-ai",
	askPairPartner: (...args: unknown[]) => askPairPartner(...args),
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import type { PairPartnerDeps } from "../../pair-ai-partner";
import { registerPhase35FeatureHandlers } from "../phase35-features-handlers";

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);
const lastCall = () => {
	const [path, init] = backendFetch.mock.calls.at(-1) as [string, RequestInit | undefined];
	return { path, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

beforeEach(() => {
	handlers.clear();
	backendFetch.mockReset();
	backendFetch.mockResolvedValue({ success: true });
	runOneShotLLM.mockReset();
	askPairPartner.mockReset();
	pageSettings.value = { provider: "", model: "" };
	registerPhase35FeatureHandlers(() => null);
});

describe("project agent health and domain agent", () => {
	it("asks the backend for the project's agent health and domain", async () => {
		await invoke(IPC_CHANNELS.AGENT_HEALTH_PROJECT, { projectPath: "/p" });
		expect(lastCall()).toMatchObject({ path: "/api/agent-health/project", body: { project_path: "/p" } });
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_PROJECT_GET, { projectPath: "/p" });
		expect(lastCall().path).toBe("/api/domain-agents/project");
	});

	it("sets a catalogue domain or none, and refuses another value", async () => {
		const set = (domain: unknown) => invoke(IPC_CHANNELS.DOMAIN_AGENTS_PROJECT_SET, { projectPath: "/p", domain });
		for (const bad of ["Fin Tech", "a;b", 3, "x".repeat(65)]) {
			expect(await set(bad)).toEqual({ success: false, error: "Invalid domain" });
		}
		expect(backendFetch).not.toHaveBeenCalled();
		await set("fintech");
		expect(lastCall()).toMatchObject({ path: "/api/domain-agents/project/set", method: "POST" });
		expect(lastCall().body).toMatchObject({ domain: "fintech" });
		await set(null);
		expect(lastCall().body).toMatchObject({ domain: null });
	});
});

describe("cognitive context of a project", () => {
	it("needs the project, and keeps only file names it can use", async () => {
		const optimize = (args: Record<string, unknown>) =>
			invoke(IPC_CHANNELS.COGNITIVE_CONTEXT_OPTIMIZE, { prompt: "p", tokenBudget: 100, ...args });
		expect(await optimize({ candidateFiles: ["a.ts"] })).toEqual({ success: false, error: "projectPath is required" });
		await optimize({ projectDir: "/p", candidateFiles: ["a.ts", 3, null, "b.ts"] });
		expect(lastCall()).toMatchObject({ path: "/api/cognitive-context/optimize", method: "POST" });
		expect(lastCall().body).toMatchObject({ candidate_files: ["a.ts", "b.ts"], project_dir: "/p" });
		await optimize({ projectDir: "/p", candidateFiles: "a.ts" });
		expect(lastCall().body).toMatchObject({ candidate_files: [] });
		await optimize({ projectDir: "/p", candidateFiles: Array.from({ length: 2500 }, (_, i) => `f${i}.ts`) });
		expect(lastCall().body.candidate_files).toHaveLength(2000);
	});
});

describe("pair room AI partner", () => {
	it("refuses a room id or a project it cannot use", async () => {
		const ask = (roomId: unknown, projectPath: unknown) => invoke(IPC_CHANNELS.PAIR_RT_ASK_AI, { roomId, projectPath });
		expect(await ask("../r", "/p")).toEqual({ success: false, error: "invalid" });
		expect(await ask(5, "/p")).toEqual({ success: false, error: "invalid" });
		expect(await ask("room-1", "")).toEqual({ success: false, error: "invalid" });
		expect(askPairPartner).not.toHaveBeenCalled();
	});

	it("reads the room, asks the page's provider and writes back as the AI", async () => {
		askPairPartner.mockResolvedValue({ success: true });
		expect(await invoke(IPC_CHANNELS.PAIR_RT_ASK_AI, { roomId: "room 1".replace(" ", "_"), projectPath: "/p" })).toEqual({
			success: true,
		});
		const [roomId, projectDir, deps] = askPairPartner.mock.calls[0] as [string, string, PairPartnerDeps];
		expect([roomId, projectDir]).toEqual(["room_1", "/p"]);

		backendFetch.mockResolvedValueOnce({ success: true, ops: [{ sequence: 1 }] });
		expect(await deps.getOps("room_1")).toEqual([{ sequence: 1 }]);
		expect(lastCall().path).toBe("/api/pair-realtime/rooms/room_1/ops?since_sequence=0");
		backendFetch.mockResolvedValueOnce({ success: false, error: "gone" });
		expect(await deps.getOps("room_1")).toBeNull();

		runOneShotLLM.mockResolvedValueOnce("answer");
		expect(await deps.complete("prompt", "system")).toBe("answer");
		expect(runOneShotLLM.mock.calls[0][0]).toMatchObject({ provider: undefined, model: undefined, projectDir: "/p" });
		pageSettings.value = { provider: "ollama", model: "qwen" };
		await deps.complete("prompt", "system");
		expect(runOneShotLLM.mock.calls[1][0]).toMatchObject({ provider: "ollama", model: "qwen" });

		expect(await deps.postChat("room_1", "hello")).toBe(true);
		expect(lastCall()).toMatchObject({ path: "/api/pair-realtime/rooms/room_1/chat", body: { actor: "pair-ai", text: "hello" } });
		backendFetch.mockResolvedValueOnce({ success: false });
		expect(await deps.postSuggestion("room_1", "a.ts", "fix", "why")).toBe(false);
		expect(lastCall()).toMatchObject({ path: "/api/pair-realtime/rooms/room_1/suggestion", method: "POST" });
	});
});
