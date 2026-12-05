/**
 * The "one scan, three events" stores share one shape: a start action that
 * refuses an empty project, a cancel, and listeners fed by the main process.
 * Each store is driven through the same story with its own IPC names and the
 * field its result lands in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupAgentCoachListeners, useAgentCoachStore } from "../agent-coach-store";
import { setupApiWatcherListeners, useApiWatcherStore } from "../api-watcher-store";
import {
	setupConsensusArbiterListeners,
	useConsensusArbiterStore,
} from "../consensus-arbiter-store";
import { setupGitSurgeonListeners, useGitSurgeonStore } from "../git-surgeon-store";
import {
	setupInjectionGuardListeners,
	useInjectionGuardStore,
} from "../injection-guard-store";
import {
	setupNotebookAgentListeners,
	useNotebookAgentStore,
} from "../notebook-agent-store";
import {
	setupRegressionGuardianListeners,
	useRegressionGuardianStore,
} from "../regression-guardian-store";
import {
	setupReleaseCoordinatorListeners,
	useReleaseCoordinatorStore,
} from "../release-coordinator-store";
import { setupSandboxListeners, useSandboxStore } from "../sandbox-store";

type AnyState = Record<string, unknown> & {
	phase: string;
	status: string;
	error: string | null;
	reset: () => void;
};

interface ScanStoreCase {
	name: string;
	/** Method syntax: each store has its own state type. */
	store: {
		getState(): unknown;
		setState(partial: Record<string, unknown>): void;
	};
	setup: () => () => void;
	api: string;
	start: string;
	cancel: string;
	cancelApi: string;
	listeners: [event: string, result: string, error: string];
	/** What the main process sends back, and where the store keeps it. */
	payload: unknown;
	field: string;
	stored: unknown;
	busy?: string;
	empty: unknown;
}

const report = { score: 3 };
const list = [{ id: "r1" }];

const cases: ScanStoreCase[] = [
	{
		name: "agent coach",
		store: useAgentCoachStore,
		setup: setupAgentCoachListeners,
		api: "runAgentCoachScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelAgentCoachScan",
		listeners: ["onAgentCoachEvent", "onAgentCoachResult", "onAgentCoachError"],
		payload: { report },
		field: "report",
		stored: report,
		empty: null,
	},
	{
		name: "API watcher",
		store: useApiWatcherStore,
		setup: setupApiWatcherListeners,
		api: "runApiWatcherScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelApiWatcherScan",
		listeners: ["onApiWatcherEvent", "onApiWatcherResult", "onApiWatcherError"],
		payload: report,
		field: "result",
		stored: report,
		empty: null,
	},
	{
		name: "consensus arbiter",
		store: useConsensusArbiterStore,
		setup: setupConsensusArbiterListeners,
		api: "runConsensusArbiterScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelConsensusArbiterScan",
		listeners: [
			"onConsensusArbiterEvent",
			"onConsensusArbiterResult",
			"onConsensusArbiterError",
		],
		payload: { result: report },
		field: "result",
		stored: report,
		empty: null,
	},
	{
		name: "git surgeon",
		store: useGitSurgeonStore,
		setup: setupGitSurgeonListeners,
		api: "runGitSurgeonScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelGitSurgeonScan",
		listeners: ["onGitSurgeonEvent", "onGitSurgeonResult", "onGitSurgeonError"],
		payload: report,
		field: "plan",
		stored: report,
		empty: null,
	},
	{
		name: "injection guard",
		store: useInjectionGuardStore,
		setup: setupInjectionGuardListeners,
		api: "runInjectionGuardScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelInjectionGuardScan",
		listeners: [
			"onInjectionGuardEvent",
			"onInjectionGuardResult",
			"onInjectionGuardError",
		],
		payload: { results: list },
		field: "results",
		stored: list,
		empty: [],
	},
	{
		name: "notebook agent",
		store: useNotebookAgentStore,
		setup: setupNotebookAgentListeners,
		api: "runNotebookAgentScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelNotebookAgentScan",
		listeners: [
			"onNotebookAgentEvent",
			"onNotebookAgentResult",
			"onNotebookAgentError",
		],
		payload: { notebooks: list },
		field: "notebooks",
		stored: list,
		empty: [],
	},
	{
		name: "regression guardian",
		store: useRegressionGuardianStore,
		setup: setupRegressionGuardianListeners,
		api: "runRegressionGuardianScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelRegressionGuardianScan",
		listeners: [
			"onRegressionGuardianEvent",
			"onRegressionGuardianResult",
			"onRegressionGuardianError",
		],
		payload: { results: list },
		field: "results",
		stored: list,
		empty: [],
	},
	{
		name: "release coordinator",
		store: useReleaseCoordinatorStore,
		setup: setupReleaseCoordinatorListeners,
		api: "runReleaseCoordinatorPlan",
		start: "startPlan",
		cancel: "cancelPlan",
		cancelApi: "cancelReleaseCoordinatorPlan",
		listeners: [
			"onReleaseCoordinatorEvent",
			"onReleaseCoordinatorResult",
			"onReleaseCoordinatorError",
		],
		payload: report,
		field: "plan",
		stored: report,
		empty: null,
		busy: "planning",
	},
	{
		name: "sandbox",
		store: useSandboxStore,
		setup: setupSandboxListeners,
		api: "runSandboxScan",
		start: "startScan",
		cancel: "cancelScan",
		cancelApi: "cancelSandboxScan",
		listeners: ["onSandboxEvent", "onSandboxResult", "onSandboxError"],
		payload: { result: report },
		field: "result",
		stored: report,
		empty: null,
	},
];

type Handler = (value: unknown) => void;

let handlers: Record<string, Handler>;
let unsubscribed: string[];
let api: Record<string, ReturnType<typeof vi.fn>>;

function install(c: ScanStoreCase) {
	handlers = {};
	unsubscribed = [];
	api = {};
	for (const name of c.listeners) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	api[c.api] = vi.fn();
	api[c.cancelApi] = vi.fn().mockResolvedValue(undefined);
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
}

describe.each(cases)("$name store", (c) => {
	const state = () => c.store.getState() as AnyState;

	beforeEach(() => {
		install(c);
		state().reset();
	});

	afterEach(() => {
		delete (globalThis as unknown as { electronAPI?: unknown }).electronAPI;
	});

	it("refuses to start without a project and never calls the main process", async () => {
		await (state()[c.start] as (p: string) => Promise<void>)("");
		expect(state().phase).toBe("error");
		expect(state().error).toBe("No project selected");
		expect(api[c.api]).not.toHaveBeenCalled();
	});

	it("keeps what the main process answers and clears the status", async () => {
		let resolve: (v: unknown) => void = () => undefined;
		api[c.api].mockReturnValue(
			new Promise((r) => {
				resolve = r;
			}),
		);
		const run = (state()[c.start] as (p: string) => Promise<void>)("/repo");
		expect(state().phase).toBe(c.busy ?? "scanning");
		expect(state().status).not.toBe("");
		resolve(c.payload);
		await run;
		expect(api[c.api]).toHaveBeenCalledWith(
			expect.objectContaining({ projectPath: "/repo" }),
		);
		expect(state().phase).toBe("complete");
		expect(state().status).toBe("");
		expect(state()[c.field]).toEqual(c.stored);
	});

	it("turns a rejected scan into an error, Error or not", async () => {
		api[c.api].mockRejectedValueOnce(new Error("backend down"));
		await (state()[c.start] as (p: string) => Promise<void>)("/repo");
		expect(state()).toMatchObject({ phase: "error", error: "backend down" });

		api[c.api].mockRejectedValueOnce("plain refusal");
		await (state()[c.start] as (p: string) => Promise<void>)("/repo");
		expect(state().error).toBe("plain refusal");
	});

	it("goes back to idle on cancel", async () => {
		c.store.setState({ phase: "scanning", status: "working" });
		await (state()[c.cancel] as () => Promise<void>)();
		expect(api[c.cancelApi]).toHaveBeenCalledOnce();
		expect(state()).toMatchObject({ phase: "idle", status: "" });
	});

	it("follows the main process events and unsubscribes all three", () => {
		const off = c.setup();
		const [event, result, error] = c.listeners;

		handlers[event]({ data: { status: "Reading files" } });
		expect(state().status).toBe("Reading files");
		// An event without a status leaves the last one shown.
		handlers[event]({ data: {} });
		handlers[event](undefined);
		expect(state().status).toBe("Reading files");

		handlers[result](c.payload);
		expect(state().phase).toBe("complete");
		expect(state()[c.field]).toEqual(c.stored);

		handlers[error]("it broke");
		expect(state()).toMatchObject({ phase: "error", error: "it broke" });

		state().reset();
		expect(state()).toMatchObject({ phase: "idle", status: "", error: null });
		expect(state()[c.field]).toEqual(c.empty);

		off();
		expect(unsubscribed.sort()).toEqual([...c.listeners].sort());
	});
});

describe("scan options", () => {
	afterEach(() => {
		delete (globalThis as unknown as { electronAPI?: unknown }).electronAPI;
	});

	it("API watcher asks for a baseline or a branch comparison", async () => {
		install(cases[1]);
		api.runApiWatcherScan.mockResolvedValue(report);
		await useApiWatcherStore.getState().startScan("/repo");
		expect(api.runApiWatcherScan).toHaveBeenLastCalledWith({
			projectPath: "/repo",
			saveBaseline: false,
			mode: "branch",
			target: "",
		});
		await useApiWatcherStore.getState().startScan("/repo", true, "main");
		expect(api.runApiWatcherScan).toHaveBeenLastCalledWith({
			projectPath: "/repo",
			saveBaseline: true,
			mode: "baseline",
			target: "main",
		});
	});

	it("sandbox rehearses a plan only when one is given", async () => {
		install(cases[8]);
		api.runSandboxScan.mockResolvedValue({ result: report });
		await useSandboxStore.getState().startScan("/repo");
		expect(api.runSandboxScan).toHaveBeenLastCalledWith({ projectPath: "/repo" });
		await useSandboxStore
			.getState()
			.startScan("/repo", { specId: "007-x", baseRef: "develop" });
		expect(api.runSandboxScan).toHaveBeenLastCalledWith({
			projectPath: "/repo",
			specId: "007-x",
			baseRef: "develop",
		});
	});
});
