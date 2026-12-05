/**
 * Flaky tests, continued: N runs of the chosen command (or only the suspects),
 * a detection that cannot read the project, a run re-reported, events outside
 * a scan ignored, and the runner listeners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupFlakyTestsListeners, useFlakyTestsStore } from "../flaky-tests-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = ["onFlakyTestsEvent", "onFlakyTestsResult", "onFlakyTestsError"];
let api: Record<string, ReturnType<typeof vi.fn>>;
const INITIAL = useFlakyTestsStore.getState();
const store = () => useFlakyTestsStore.getState();

beforeEach(() => {
	api = {
		runFlakyTestsScan: vi.fn(),
		detectFlakyTestCommands: vi.fn(),
		cancelFlakyTestsScan: vi.fn().mockResolvedValue(true),
	};
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	vi.stubGlobal("electronAPI", api);
	useFlakyTestsStore.setState(INITIAL, true);
});

afterEach(() => vi.unstubAllGlobals());

describe("runs", () => {
	it("refuses without a project", async () => {
		await store().startRuns("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
		expect(api.runFlakyTestsScan).not.toHaveBeenCalled();
	});

	it("runs the chosen command N times, only on the suspects when given", async () => {
		store().setCommandId("pytest" as never);
		store().setRuns(7);
		api.runFlakyTestsScan.mockResolvedValue({ tests: [] });
		const pending = store().startRuns("/repo", ["test_a", "test_b"]);
		expect(store().activity).toMatchObject({ mode: "run", runs: 7 });
		await pending;
		expect(api.runFlakyTestsScan).toHaveBeenLastCalledWith({
			projectPath: "/repo",
			mode: "run",
			runs: 7,
			commandId: "pytest",
			only: ["test_a", "test_b"],
		});
		expect(store()).toMatchObject({ phase: "complete", report: { tests: [] } });

		await store().startRuns("/repo");
		expect(api.runFlakyTestsScan).toHaveBeenLastCalledWith({
			projectPath: "/repo",
			mode: "run",
			runs: 7,
			commandId: "pytest",
		});
	});

	it("shows why the runs failed", async () => {
		api.runFlakyTestsScan.mockRejectedValueOnce(new Error("no tests found"));
		await store().startRuns("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no tests found" });
		api.runFlakyTestsScan.mockRejectedValueOnce("exit 2");
		await store().startScan("/repo");
		expect(store().error).toBe("exit 2");
	});

	it("drops the answer of runs cancelled meanwhile", async () => {
		let answer: (v: unknown) => void = () => undefined;
		api.runFlakyTestsScan.mockReturnValueOnce(
			new Promise((r) => {
				answer = r;
			}),
		);
		const pending = store().startRuns("/repo");
		await store().cancelScan();
		answer({ tests: [1] });
		await pending;
		expect(store()).toMatchObject({ phase: "idle", report: null });
	});
});

describe("detection", () => {
	it("needs a project", async () => {
		await store().detectCommands("");
		expect(api.detectFlakyTestCommands).not.toHaveBeenCalled();
	});

	it("offers the first detected command, or auto when there is none", async () => {
		api.detectFlakyTestCommands.mockResolvedValueOnce({ commands: [{ id: "vitest" }, { id: "pytest" }], remote: true });
		await store().detectCommands("/repo");
		expect(store()).toMatchObject({ commandId: "vitest", remote: true, detectedFor: "/repo", detecting: false });
		api.detectFlakyTestCommands.mockResolvedValueOnce({ commands: [], remote: false });
		await store().detectCommands("/other");
		expect(store().commandId).toBe("auto");
	});

	it("offers nothing when the project cannot be read", async () => {
		useFlakyTestsStore.setState({ commands: [{ id: "x" }] as never, remote: true });
		api.detectFlakyTestCommands.mockRejectedValueOnce(new Error("gone"));
		await store().detectCommands("/repo");
		expect(store()).toMatchObject({ detectedFor: "/repo", commands: [], remote: false, detecting: false });
	});
});

describe("events", () => {
	it("ignores events outside a scan or without data", () => {
		store().applyEvent({ type: "progress", data: { code: "running" } } as never);
		useFlakyTestsStore.setState({ phase: "scanning" });
		store().applyEvent({ type: "progress" } as never);
		store().applyEvent(undefined as never);
		expect(store().activity.code).toBe("");
	});

	it("counts reports and replaces a run reported twice", () => {
		useFlakyTestsStore.setState({ phase: "scanning", status: "kept" });
		store().applyEvent({ type: "progress", data: { reports: 2 } } as never);
		expect(store()).toMatchObject({ activity: { reports: 2 }, status: "kept" });
		const finished = { code: "run_finished", run: 1, passed: 3 };
		store().applyEvent({ type: "progress", data: finished } as never);
		store().applyEvent({ type: "progress", data: { ...finished, passed: 4, failed: 1, exitCode: 1, timedOut: true, durationS: 9 } } as never);
		expect(store().activity.finished).toEqual([
			{ run: 1, passed: 4, failed: 1, exitCode: 1, timedOut: true, durationS: 9 },
		]);
		store().applyEvent({ type: "progress", data: { code: "run_finished", run: 2 } } as never);
		expect(store().activity.finished[1]).toEqual({
			run: 2,
			passed: 0,
			failed: 0,
			exitCode: null,
			timedOut: false,
			durationS: 0,
		});
	});

	it("follows the runner through its listeners and unsubscribes", () => {
		const off = setupFlakyTestsListeners();
		useFlakyTestsStore.setState({ phase: "scanning" });
		handlers.onFlakyTestsEvent({ type: "start", data: { code: "running", status: "Run 1" } });
		expect(store()).toMatchObject({ status: "Run 1", activity: { code: "running" } });
		handlers.onFlakyTestsError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		handlers.onFlakyTestsResult({ tests: [] });
		expect(store()).toMatchObject({ phase: "complete", report: { tests: [] } });
		store().setStatus("done");
		expect(store().status).toBe("done");
		store().reset();
		expect(store()).toMatchObject({ phase: "idle", status: "", report: null, error: null });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});
