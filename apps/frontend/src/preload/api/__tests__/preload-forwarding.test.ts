/**
 * Every method of these preload modules is a thin door to the main process:
 * a call goes out on a declared IPC channel with its arguments as given and
 * hands back what the main process answers, and a listener forwards each
 * event without Electron's event object, then removes exactly its own handler.
 * A method that goes out on an undeclared channel, keeps a handler after its
 * cleanup or leaks the event object fails here.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

const ipc = vi.hoisted(() => ({
	invoke: vi.fn(),
	send: vi.fn(),
	on: vi.fn(),
	once: vi.fn(),
	removeListener: vi.fn(),
	removeAllListeners: vi.fn(),
	off: vi.fn(),
	setMaxListeners: vi.fn(),
}));
vi.mock("electron", () => ({ ipcRenderer: ipc }));

import { createTerminalAPI } from "../terminal-api";
import { createTaskAPI } from "../task-api";
import { createConflictPredictorAPI } from "../modules/conflict-predictor-api";
import { createNaturalLanguageGitAPI } from "../natural-language-git-api";
import { createAppEmulatorAPI } from "../modules/app-emulator-api";
import { createTestGenerationAPI } from "../modules/test-generation-api";
import { createProjectAPI } from "../project-api";
import { createVisualProgrammingAPI } from "../modules/visual-programming-api";
import { createProfileAPI } from "../profile-api";
import { createCodePlaygroundAPI } from "../modules/code-playground-api";
import { createSettingsAPI } from "../settings-api";
import { createCostAPI } from "../modules/cost-api";
import { createPhase35FeaturesAPI } from "../modules/phase35-features-api";
import { createReleaseCoordinatorAPI } from "../modules/release-coordinator-api";
import { createSelfHealingAPI } from "../modules/self-healing-api";
import { createAccessibilityAPI } from "../modules/accessibility-api";
import { createAgentCoachAPI } from "../modules/agent-coach-api";
import { createApiWatcherAPI } from "../modules/api-watcher-api";
import { createConsensusArbiterAPI } from "../modules/consensus-arbiter-api";
import { createDocDriftAPI } from "../modules/doc-drift-api";
import { createFlakyTestsAPI } from "../modules/flaky-tests-api";
import { createGitSurgeonAPI } from "../modules/git-surgeon-api";
import { createI18nAgentAPI } from "../modules/i18n-agent-api";
import { createInjectionGuardAPI } from "../modules/injection-guard-api";
import { createNotebookAgentAPI } from "../modules/notebook-agent-api";
import { createOnboardingAgentAPI } from "../modules/onboarding-agent-api";
import { createRegressionGuardianAPI } from "../modules/regression-guardian-api";
import { createSandboxAPI } from "../modules/sandbox-api";
import { createMobileAPI } from "../modules/mobile-api";
import { createSwarmAPI } from "../modules/swarm-api";
import { createAppUpdateAPI } from "../app-update-api";
import { createSecureStorageAPI } from "../secure-storage-api";
import { createAutomationsAPI } from "../modules/automations-api";
import { createCarbonProfilerAPI } from "../modules/carbon-profiler-api";
import { createComplianceAPI } from "../modules/compliance-api";
import { createDocumentationAPI } from "../modules/documentation-api";
import { createServerAuthAPI } from "../modules/server-auth-api";

type Factory = () => object;
const MODULES: Array<[string, Factory]> = [
	["terminal-api.ts", createTerminalAPI],
	["task-api.ts", createTaskAPI],
	["modules/conflict-predictor-api.ts", createConflictPredictorAPI],
	["natural-language-git-api.ts", createNaturalLanguageGitAPI],
	["modules/app-emulator-api.ts", createAppEmulatorAPI],
	["modules/test-generation-api.ts", createTestGenerationAPI],
	["project-api.ts", createProjectAPI],
	["modules/visual-programming-api.ts", createVisualProgrammingAPI],
	["profile-api.ts", createProfileAPI],
	["modules/code-playground-api.ts", createCodePlaygroundAPI],
	["settings-api.ts", createSettingsAPI],
	["modules/cost-api.ts", createCostAPI],
	["modules/phase35-features-api.ts", createPhase35FeaturesAPI],
	["modules/release-coordinator-api.ts", createReleaseCoordinatorAPI],
	["modules/self-healing-api.ts", createSelfHealingAPI],
	["modules/accessibility-api.ts", createAccessibilityAPI],
	["modules/agent-coach-api.ts", createAgentCoachAPI],
	["modules/api-watcher-api.ts", createApiWatcherAPI],
	["modules/consensus-arbiter-api.ts", createConsensusArbiterAPI],
	["modules/doc-drift-api.ts", createDocDriftAPI],
	["modules/flaky-tests-api.ts", createFlakyTestsAPI],
	["modules/git-surgeon-api.ts", createGitSurgeonAPI],
	["modules/i18n-agent-api.ts", createI18nAgentAPI],
	["modules/injection-guard-api.ts", createInjectionGuardAPI],
	["modules/notebook-agent-api.ts", createNotebookAgentAPI],
	["modules/onboarding-agent-api.ts", createOnboardingAgentAPI],
	["modules/regression-guardian-api.ts", createRegressionGuardianAPI],
	["modules/sandbox-api.ts", createSandboxAPI],
	["modules/mobile-api.ts", createMobileAPI],
	["modules/swarm-api.ts", createSwarmAPI],
	["app-update-api.ts", createAppUpdateAPI],
	["secure-storage-api.ts", createSecureStorageAPI],
	["modules/automations-api.ts", createAutomationsAPI],
	["modules/carbon-profiler-api.ts", createCarbonProfilerAPI],
	["modules/compliance-api.ts", createComplianceAPI],
	["modules/documentation-api.ts", createDocumentationAPI],
	["modules/server-auth-api.ts", createServerAuthAPI],
];

const CHANNELS = new Set<string>(Object.values(IPC_CHANNELS) as string[]);
const EVENT = { sender: "main" };
const PAYLOAD = ["p1", 2, { ok: true }, "p4", "p5", "p6"];
const ANSWER = { success: true, data: "answer" };
// Their third argument is an AbortSignal, replaced on the wire by a request id:
// "a cancel reaches the main process" below covers them.
const OWN_TESTS = new Set(["testConnection", "discoverModels"]);

beforeEach(() => {
	for (const fn of [ipc.invoke, ipc.send, ipc.on, ipc.once, ipc.off, ipc.removeListener, ipc.removeAllListeners]) {
		fn.mockReset();
	}
	ipc.invoke.mockResolvedValue(ANSWER);
	// As in Electron, `on` hands back `ipcRenderer` itself.
	ipc.on.mockImplementation(() => ipc);
});

type Api = Record<string, (...args: unknown[]) => unknown>;
const methods = MODULES.flatMap(([file, create]) =>
	Object.entries(create())
		.filter(([name, value]) => typeof value === "function" && !OWN_TESTS.has(name))
		.map(([name]) => [file, name, create as unknown as () => Api] as const),
);
const isListener = (name: string) => /^on[A-Z]/.test(name);
const isRemover = (name: string) => /^remove\w+Listener$/.test(name);

/** Every value a call carried, objects and arrays opened. */
function carried(values: unknown[]): unknown[] {
	return values.flatMap((v) =>
		v && typeof v === "object" ? [v, ...carried(Object.values(v as Record<string, unknown>))] : [v],
	);
}

/** Registers a listener and hands back what it put on the channel. */
function listen(api: Api, name: string) {
	const callback = vi.fn();
	const stop = api[name](callback);
	expect(ipc.on).toHaveBeenCalledTimes(1);
	const [channel, handler] = ipc.on.mock.calls[0];
	return { callback, stop, channel: channel as string, handler };
}

describe.each(methods.filter(([, name]) => isListener(name)))("%s %s", (_file, name, create) => {
	it("forwards each event without the Electron event, then removes its own handler", () => {
		const api = create();
		const { callback, stop, channel, handler } = listen(api, name);
		expect(CHANNELS).toContain(channel);
		handler(EVENT, ...PAYLOAD);
		expect(callback).toHaveBeenCalledTimes(1);
		const received = callback.mock.calls[0];
		expect(received).not.toContain(EVENT);
		expect(received).toEqual(PAYLOAD.slice(0, received.length));

		// A listener either hands back its cleanup, or is removed by its
		// remove…Listener twin given the same callback.
		if (typeof stop === "function") {
			stop();
		} else {
			const twin = `remove${name.slice(2)}Listener`;
			expect(api[twin]).toBeTypeOf("function");
			api[twin](callback);
		}
		const removals = [...ipc.removeListener.mock.calls, ...ipc.off.mock.calls];
		expect(removals).toEqual([[channel, handler]]);
		expect(ipc.removeAllListeners).not.toHaveBeenCalled();
	});
});

describe.each(methods.filter(([, name]) => isRemover(name)))("%s %s", (_file, name, create) => {
	it("does nothing for a callback that was never registered", () => {
		create()[name](vi.fn());
		expect(ipc.removeListener).not.toHaveBeenCalled();
	});
});

describe.each(methods.filter(([, name]) => !isListener(name) && !isRemover(name)))("%s %s", (_file, name, create) => {
	it("goes out on a declared channel with its arguments and returns the answer", async () => {
		const method = create()[name];
		// Objects, so that an argument spread into the payload is still found.
		const tags = ["a1", "a2", "a3", "a4"];
		const result = await method(...tags.map((tag) => ({ tag })));
		const calls = [...ipc.invoke.mock.calls, ...ipc.send.mock.calls];
		expect(calls).toHaveLength(1);
		const [channel, ...sent] = calls[0];
		expect(CHANNELS).toContain(channel);
		const values = carried(sent);
		for (const tag of tags.slice(0, method.length)) expect(values).toContain(tag);
		if (ipc.invoke.mock.calls.length && result !== undefined) expect(result).toEqual(ANSWER);
	});
});

describe("a cancel reaches the main process", () => {
	const [, create] = MODULES.find(([file]) => file === "profile-api.ts") as [string, Factory];
	const api = () => create() as Api;
	const cases = [
		["testConnection", IPC_CHANNELS.PROFILES_TEST_CONNECTION, IPC_CHANNELS.PROFILES_TEST_CONNECTION_CANCEL],
		["discoverModels", IPC_CHANNELS.PROFILES_DISCOVER_MODELS, IPC_CHANNELS.PROFILES_DISCOVER_MODELS_CANCEL],
	] as const;

	it.each(cases)("%s sends its request id, and the same id to cancel it", async (name, channel, cancel) => {
		const controller = new AbortController();
		await expect(api()[name]("https://api.example", "key", controller.signal, "prof-1")).resolves.toEqual(ANSWER);
		const [sentChannel, url, key, requestId, profileId] = ipc.invoke.mock.calls[0];
		expect([sentChannel, url, key, profileId]).toEqual([channel, "https://api.example", "key", "prof-1"]);
		expect(typeof requestId).toBe("number");
		controller.abort();
		controller.abort();
		expect(ipc.send.mock.calls).toEqual([[cancel, requestId]]);
	});

	it.each(cases)("%s refuses an already aborted request without asking", async (name) => {
		const controller = new AbortController();
		controller.abort();
		await expect(api()[name]("u", "k", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
		expect(ipc.invoke).not.toHaveBeenCalled();
	});

	it.each(cases)("%s still asks when the signal lost its methods on the way", async (name) => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await api()[name]("u", "k", { aborted: false } as AbortSignal);
		expect(ipc.invoke).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it.each(cases)("%s still asks when the cancel cannot be wired", async (name) => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const signal = {
			aborted: false,
			addEventListener: () => {
				throw new Error("detached");
			},
		} as unknown as AbortSignal;
		await api()[name]("u", "k", signal);
		expect(ipc.invoke).toHaveBeenCalledTimes(1);
		expect(error).toHaveBeenCalledWith("[preload/profile-api] Error adding abort listener:", expect.any(Error));
		error.mockRestore();
	});
});

describe("test generation listeners", () => {
	const [, create] = MODULES.find(([file]) => file === "modules/test-generation-api.ts") as [string, Factory];
	const names = [
		"onTestGenerationStatus",
		"onTestGenerationError",
		"onTestGenerationResult",
		"onTestGenerationComplete",
		"onTestGenerationProgress",
		"onTestGenerationCode",
	];

	it.each(names)("%s registered twice with one callback keeps a single handler", (name) => {
		const api = create() as Api;
		const callback = vi.fn();
		api[name](callback);
		api[name](callback);
		const [[channel, first], [, second]] = ipc.on.mock.calls;
		expect(ipc.removeListener.mock.calls).toEqual([[channel, first]]);
		api[`remove${name.slice(2)}Listener`](callback);
		expect(ipc.removeListener.mock.calls).toEqual([
			[channel, first],
			[channel, second],
		]);
	});
});

describe("app update install", () => {
	it("logs a refused install instead of throwing into the page", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		ipc.invoke.mockRejectedValueOnce(new Error("no update downloaded"));
		const [, create] = MODULES.find(([file]) => file === "app-update-api.ts") as [string, Factory];
		(create() as Api).installAppUpdate();
		await vi.waitFor(() => expect(error).toHaveBeenCalledWith("[app-update] Install failed:", expect.any(Error)));
		error.mockRestore();
	});
});
