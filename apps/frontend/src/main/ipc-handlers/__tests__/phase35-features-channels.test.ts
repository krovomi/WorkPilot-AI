/**
 * The rest of the Phase 3-5 channels (phase35-features-handlers.ts): each one
 * turns the renderer's request into the backend's, with its defaults, and the
 * pair room's live stream relays the backend's events to the window until it
 * is closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: vi.fn() }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => ({}) }));
vi.mock("../../pair-ai-partner", () => ({ PAIR_AI_USER_ID: "pair-ai", askPairPartner: vi.fn() }));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerPhase35FeatureHandlers } from "../phase35-features-handlers";

const sent: Array<[string, unknown]> = [];
let window: { isDestroyed: () => boolean; webContents: { send: (c: string, p: unknown) => void } } | null;

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);
const lastCall = () => {
	const [path, init] = backendFetch.mock.calls.at(-1) as [string, RequestInit | undefined];
	return { path, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined };
};

beforeEach(() => {
	handlers.clear();
	sent.length = 0;
	window = { isDestroyed: () => false, webContents: { send: (c, p) => sent.push([c, p]) } };
	backendFetch.mockReset();
	backendFetch.mockResolvedValue({ success: true });
	registerPhase35FeatureHandlers(() => window as never);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("requests turned into the backend's", () => {
	it("scores a project's longevity, and needs the project", async () => {
		expect(await invoke(IPC_CHANNELS.LONGEVITY_SCORE, { projectPath: "" })).toEqual({
			success: false,
			error: "projectPath is required",
		});
		await invoke(IPC_CHANNELS.LONGEVITY_SCORE, { projectPath: "/p" });
		expect(lastCall()).toEqual({ path: "/api/longevity/score", method: "POST", body: { project_path: "/p" } });
	});

	it("routes and compares models with the request as it is", async () => {
		await invoke(IPC_CHANNELS.MODEL_ROUTER_ROUTE, { task: "refactor" });
		expect(lastCall()).toEqual({ path: "/api/model-router/route", method: "POST", body: { task: "refactor" } });
		await invoke(IPC_CHANNELS.MODEL_ROUTER_COMPARE, { task: "refactor" });
		expect(lastCall().path).toBe("/api/model-router/compare");
	});

	it("lists the domains, reads one, and builds an agent with or without a project", async () => {
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_LIST);
		expect(backendFetch).toHaveBeenLastCalledWith("/api/domain-agents/domains");
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_PROFILE, { domain: "health care" });
		expect(lastCall().path).toBe("/api/domain-agents/profile/health%20care");
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_BUILD, { domain: "fintech", role: "coder", projectPath: "/p" });
		expect(lastCall().body).toEqual({ domain: "fintech", role: "coder", project_path: "/p" });
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_BUILD, { domain: "fintech", role: "coder", projectPath: "" });
		expect(lastCall().body.project_path).toBeNull();
		await invoke(IPC_CHANNELS.DOMAIN_AGENTS_BUILD, { domain: "fintech", role: "coder" });
		expect(lastCall().body.project_path).toBeNull();
	});

	it("scans and analyses CI logs, with an empty label by default", async () => {
		await invoke(IPC_CHANNELS.CICD_ANOMALY_SCAN, { log: "ERROR x" });
		expect(lastCall()).toEqual({
			path: "/api/cicd-anomaly/scan",
			method: "POST",
			body: { log: "ERROR x", label: "" },
		});
		await invoke(IPC_CHANNELS.CICD_ANOMALY_SCAN, { log: "ERROR x", label: "build 12" });
		expect(lastCall().body.label).toBe("build 12");
		await invoke(IPC_CHANNELS.CICD_ANOMALY_ANALYSE, { samples: [{ label: "a", text: "b" }] });
		expect(lastCall()).toMatchObject({ path: "/api/cicd-anomaly/analyse", body: { samples: [{ label: "a", text: "b" }] } });
	});

	it("scans licences online with the permissive policy unless told otherwise", async () => {
		await invoke(IPC_CHANNELS.LICENSE_GOV_SCAN, { projectPath: "/p" });
		expect(lastCall().body).toEqual({
			project_path: "/p",
			policy: "permissive_only",
			license_overrides: null,
			online: true,
		});
		const overrides = [{ name: "left-pad", license: "MIT" }];
		await invoke(IPC_CHANNELS.LICENSE_GOV_SCAN, {
			projectPath: "/p",
			policy: "copyleft_ok",
			licenseOverrides: overrides,
			online: false,
		});
		expect(lastCall().body).toEqual({
			project_path: "/p",
			policy: "copyleft_ok",
			license_overrides: overrides,
			online: false,
		});
	});

	it("scans the architecture, saves its baseline and compares with it", async () => {
		for (const [channel, path] of [
			[IPC_CHANNELS.ARCH_DRIFT_SCAN, "/api/architecture/drift/scan"],
			[IPC_CHANNELS.ARCH_DRIFT_SAVE_BASELINE, "/api/architecture/drift/save-baseline"],
			[IPC_CHANNELS.ARCH_DRIFT_COMPARE, "/api/architecture/drift/compare"],
		]) {
			await invoke(channel, { projectPath: "/p" });
			expect(lastCall()).toEqual({ path, method: "POST", body: { project_path: "/p" } });
		}
	});

	it("lists, captures, compares and deletes test generations", async () => {
		await invoke(IPC_CHANNELS.GEN_TESTS_LIST, { projectPath: "/my p" });
		expect(lastCall().path).toBe("/api/generational-tests/list?project_path=%2Fmy%20p");
		await invoke(IPC_CHANNELS.GEN_TESTS_CAPTURE, { projectPath: "/p", label: "v1", report: "r" });
		expect(lastCall()).toMatchObject({
			path: "/api/generational-tests/capture",
			body: { project_path: "/p", label: "v1", report: "r" },
		});
		await invoke(IPC_CHANNELS.GEN_TESTS_COMPARE, { projectPath: "/p", baselineLabel: "v1", report: "r2" });
		expect(lastCall().body).toEqual({ project_path: "/p", baseline_label: "v1", report: "r2" });
		await invoke(IPC_CHANNELS.GEN_TESTS_DELETE, { projectPath: "/p", label: "v 1" });
		expect(lastCall()).toMatchObject({ path: "/api/generational-tests/v%201?project_path=%2Fp", method: "DELETE" });
	});

	it("finds the locales, reads a namespace and changes it", async () => {
		await invoke(IPC_CHANNELS.I18N_EDITOR_DETECT, { projectPath: "/p" });
		expect(lastCall()).toMatchObject({ path: "/api/i18n-scaler/detect", body: { project_dir: "/p" } });
		await invoke(IPC_CHANNELS.I18N_EDITOR_NAMESPACES, { localesDir: "/p/locales" });
		expect(lastCall()).toMatchObject({ path: "/api/i18n-scaler/namespaces", body: { locales_dir: "/p/locales" } });
		await invoke(IPC_CHANNELS.I18N_EDITOR_NAMESPACE, { localesDir: "/p/locales", namespace: "common" });
		expect(lastCall().body).toEqual({ locales_dir: "/p/locales", namespace: "common", reference_locale: null });
		await invoke(IPC_CHANNELS.I18N_EDITOR_NAMESPACE, {
			localesDir: "/p/locales",
			namespace: "common",
			referenceLocale: "fr",
		});
		expect(lastCall().body.reference_locale).toBe("fr");
		await invoke(IPC_CHANNELS.I18N_EDITOR_MUTATE, {
			localesDir: "/p/locales",
			namespace: "common",
			operations: [{ op: "set" }],
			fingerprints: { en: "abc" },
		});
		expect(lastCall()).toMatchObject({
			path: "/api/i18n-scaler/mutate",
			body: { locales_dir: "/p/locales", namespace: "common", operations: [{ op: "set" }], fingerprints: { en: "abc" } },
		});
	});

	it("creates, reads, joins and leaves a pair room, and posts to it", async () => {
		await invoke(IPC_CHANNELS.PAIR_RT_CREATE_ROOM, { roomId: "r1" });
		expect(lastCall()).toEqual({ path: "/api/pair-realtime/rooms", method: "POST", body: { room_id: "r1" } });
		await invoke(IPC_CHANNELS.PAIR_RT_GET_ROOM, { roomId: "r 1" });
		expect(lastCall().path).toBe("/api/pair-realtime/rooms/r%201");
		await invoke(IPC_CHANNELS.PAIR_RT_JOIN, { roomId: "r1", userId: "u1", displayName: "Ana" });
		expect(lastCall()).toMatchObject({
			path: "/api/pair-realtime/rooms/r1/join",
			body: { user_id: "u1", display_name: "Ana", role: "navigator" },
		});
		await invoke(IPC_CHANNELS.PAIR_RT_JOIN, { roomId: "r1", userId: "u1", displayName: "Ana", role: "driver" });
		expect(lastCall().body.role).toBe("driver");
		await invoke(IPC_CHANNELS.PAIR_RT_LEAVE, { roomId: "r1", userId: "u1" });
		expect(lastCall()).toMatchObject({ path: "/api/pair-realtime/rooms/r1/leave", body: { user_id: "u1" } });
		await invoke(IPC_CHANNELS.PAIR_RT_CHAT, { roomId: "r1", actor: "u1", text: "hi" });
		expect(lastCall()).toMatchObject({ path: "/api/pair-realtime/rooms/r1/chat", body: { actor: "u1", text: "hi" } });
		await invoke(IPC_CHANNELS.PAIR_RT_CURSOR, { roomId: "r1", actor: "u1", filePath: "a.ts", line: 3, column: 7 });
		expect(lastCall()).toMatchObject({
			path: "/api/pair-realtime/rooms/r1/cursor",
			body: { actor: "u1", file_path: "a.ts", line: 3, column: 7 },
		});
	});
});

describe("the pair room's live stream", () => {
	/** A stream body sending these chunks, then ending. */
	function body(...chunks: string[]) {
		const encoder = new TextEncoder();
		return new ReadableStream<Uint8Array>({
			start(controller) {
				for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
				controller.close();
			},
		});
	}

	const subscribe = (args: Record<string, unknown> = {}) =>
		invoke(IPC_CHANNELS.PAIR_RT_SUBSCRIBE, { roomId: "r1", ...args }) as Promise<{
			success: boolean;
			subscriptionId: string;
		}>;
	const unsubscribe = (subscriptionId: string) =>
		invoke(IPC_CHANNELS.PAIR_RT_UNSUBSCRIBE, { subscriptionId }) as Promise<{ closed: boolean }>;

	it("relays each event the backend sends, skipping what is not one", async () => {
		const fetch = vi.fn(async (_url: string) => ({
			ok: true,
			status: 200,
			body: body(
				'event: op\ndata: {"sequence":4}\n\n\n\nevent: ping\n\n',
				"data: { broken\n\nda",
				'ta: {"sequence":5}\n\n',
			),
		}));
		vi.stubGlobal("fetch", fetch);
		const { subscriptionId } = await subscribe({ sinceSequence: 3 });
		expect(subscriptionId).toMatch(/^r1-\d+-/);
		await vi.waitFor(() => expect(sent).toHaveLength(2));
		expect(sent).toEqual([
			[IPC_CHANNELS.PAIR_RT_OP_EVENT, { subscriptionId, op: { sequence: 4 } }],
			[IPC_CHANNELS.PAIR_RT_OP_EVENT, { subscriptionId, op: { sequence: 5 } }],
		]);
		expect(fetch.mock.calls[0][0]).toBe("http://127.0.0.1:9000/api/pair-realtime/rooms/r1/stream?since_sequence=3");
		// Ended: nothing left to close.
		await vi.waitFor(async () => expect((await unsubscribe(subscriptionId)).closed).toBe(false));
	});

	it("says why the stream failed, from the start or along the way", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, body: null })));
		const first = await subscribe();
		await vi.waitFor(() =>
			expect(sent).toEqual([
				[IPC_CHANNELS.PAIR_RT_STREAM_ERROR, { subscriptionId: first.subscriptionId, error: "HTTP 503" }],
			]),
		);
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, body: null })));
		await subscribe();
		await vi.waitFor(() => expect(sent[1][1]).toMatchObject({ error: "HTTP 200" }));
		vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("ECONNREFUSED")).mockRejectedValueOnce("reset"));
		await subscribe();
		await vi.waitFor(() => expect(sent[2][1]).toMatchObject({ error: "ECONNREFUSED" }));
		await subscribe();
		await vi.waitFor(() => expect(sent[3][1]).toMatchObject({ error: "reset" }));
	});

	it("stops quietly when the renderer closes it", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(
				(_url: string, init: { signal: AbortSignal }) =>
					new Promise((_resolve, reject) =>
						init.signal.addEventListener("abort", () => reject(new Error("aborted"))),
					),
			),
		);
		const { subscriptionId } = await subscribe();
		expect(await unsubscribe(subscriptionId)).toEqual({ success: true, closed: true });
		expect(await unsubscribe(subscriptionId)).toEqual({ success: true, closed: false });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(sent).toEqual([]);
	});

	it("sends nothing to a closed or missing window", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, body: null })));
		window = { isDestroyed: () => true, webContents: { send: (c, p) => sent.push([c, p]) } };
		await subscribe();
		window = null;
		await subscribe();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(sent).toEqual([]);
	});
});
