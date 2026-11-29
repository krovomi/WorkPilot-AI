/**
 * Small stores of the task panel and its dialogs, on their edges: agent
 * questions kept per task and followed through their listeners, document
 * insights that drop a replaced answer, a spec review that drops the answer
 * for a spec no longer selected, the smart estimation without its runner, and
 * the dependency sentinel dialog.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchDocintel = vi.hoisted(() => vi.fn());
vi.mock("../../lib/agent-tools-api", () => ({ fetchDocintel }));

import { openDependencySentinelDialog, useDependencySentinelStore } from "../dependency-sentinel-store";
import { useDocintelStore } from "../docintel-store";
import {
	setupSmartEstimationListeners,
	startSmartEstimation,
	useSmartEstimationStore,
} from "../smart-estimation-store";
import { useSpecApprovalStore } from "../spec-approval-store";
import { answerTaskPermission, setupTaskPermissionListeners, useTaskPermissionStore } from "../task-permission-store";

const question = (taskId: string, requestId: string) => ({ taskId, requestId, options: [] }) as never;

beforeEach(() => fetchDocintel.mockReset());
afterEach(() => vi.unstubAllGlobals());

describe("agent questions", () => {
	beforeEach(() => useTaskPermissionStore.setState({ byTask: {} }));

	it("keeps the other questions of a task when one is resolved", () => {
		const store = useTaskPermissionStore.getState();
		store.remove("t1", "r1");
		expect(useTaskPermissionStore.getState().byTask).toEqual({});
		store.add(question("t1", "r1"));
		store.add(question("t1", "r2"));
		store.remove("t1", "r1");
		expect(useTaskPermissionStore.getState().byTask.t1).toEqual([question("t1", "r2")]);
	});

	it("says the process is gone without the bridge", async () => {
		vi.stubGlobal("electronAPI", {});
		await expect(answerTaskPermission(question("t1", "r1"), "allow")).resolves.toEqual({ ok: false, reason: "process_gone" });
	});

	it("follows the questions through the listeners, once per window", async () => {
		let onRequest: (r: unknown) => void = () => undefined;
		let onCleared: (t: string, r: string) => void = () => undefined;
		const off = vi.fn();
		const api = {
			onTaskPermissionRequest: vi.fn((cb) => {
				onRequest = cb;
				return off;
			}),
			onTaskPermissionCleared: vi.fn((cb) => {
				onCleared = cb;
				return off;
			}),
			listTaskPermissions: vi.fn().mockRejectedValue(new Error("main restarting")),
		};
		vi.stubGlobal("electronAPI", api);
		const teardown = setupTaskPermissionListeners();
		expect(setupTaskPermissionListeners()).toBe(teardown);
		onRequest(question("t1", "r1"));
		expect(useTaskPermissionStore.getState().byTask.t1).toHaveLength(1);
		onCleared("t1", "r1");
		expect(useTaskPermissionStore.getState().byTask.t1).toBeUndefined();
		await Promise.resolve();
		teardown();
		expect(off).toHaveBeenCalledTimes(2);
	});
});

describe("document insights", () => {
	const store = () => useDocintelStore.getState();
	beforeEach(() => useDocintelStore.setState({ byTask: {} }));

	it("asks nothing for a task without a spec, and clears an unknown task without a change", async () => {
		await store().load({ taskId: "t1", projectDir: "/repo" });
		expect(fetchDocintel).not.toHaveBeenCalled();
		const before = store().byTask;
		store().clear("unknown");
		expect(store().byTask).toBe(before);
	});

	it("drops a replaced answer and keeps loading on its own abort", async () => {
		let answer: (v: unknown) => void = () => undefined;
		fetchDocintel
			.mockReturnValueOnce(
				new Promise((r) => {
					answer = r;
				}),
			)
			.mockResolvedValueOnce({ ok: false, error: "aborted" });
		const first = store().load({ taskId: "t1", specDir: "/repo/.workpilot/specs/001" });
		await store().load({ taskId: "t1", specDir: "/repo/.workpilot/specs/001" });
		answer({ ok: true, data: { adrs: ["old"] } });
		await first;
		expect(store().byTask.t1).toMatchObject({ data: null, loading: true });
	});
});

describe("spec review", () => {
	const store = () => useSpecApprovalStore.getState();
	beforeEach(() => store().clear());

	it("drops the answer for a spec no longer selected", async () => {
		let answer: (v: unknown) => void = () => undefined;
		const invoke = vi
			.fn()
			.mockReturnValueOnce(
				new Promise((r) => {
					answer = r;
				}),
			)
			.mockResolvedValueOnce({ success: true, data: { spec: "B" } });
		vi.stubGlobal("electronAPI", { invoke });
		const first = store().loadContent("/repo", "001");
		await store().loadContent("/repo", "002");
		answer({ success: true, data: { spec: "A" } });
		await first;
		expect(store()).toMatchObject({ contentFor: "002", content: { spec: "B" }, isLoading: false });
	});

	it("says why the spec could not be read", async () => {
		const invoke = vi.fn().mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("gone"));
		vi.stubGlobal("electronAPI", { invoke });
		await store().loadContent("/repo", "001");
		expect(store()).toMatchObject({ error: "Failed to load the specification", isLoading: false });
		await store().loadContent("/repo", "001");
		expect(store().error).toBe("Error: gone");
	});
});

describe("smart estimation", () => {
	const store = () => useSmartEstimationStore.getState();
	beforeEach(() => store().openDialog("Add SSO"));

	it("says it cannot run without its runner, and why a run was refused", async () => {
		vi.stubGlobal("electronAPI", {});
		startSmartEstimation("p1");
		expect(store().error).toBe("Smart estimation is unavailable in this environment.");

		vi.stubGlobal("electronAPI", { runSmartEstimation: vi.fn().mockRejectedValue(new Error("unknown project")) });
		startSmartEstimation("p1");
		await vi.waitFor(() => expect(store().error).toBe("unknown project"));
		vi.stubGlobal("electronAPI", { runSmartEstimation: vi.fn().mockRejectedValue("no python") });
		startSmartEstimation("p1");
		await vi.waitFor(() => expect(store().error).toBe("no python"));
	});

	it("shows the runner's error and its result", () => {
		const handlers: Record<string, (v: unknown) => void> = {};
		const on = (name: string) => (cb: (v: unknown) => void) => {
			handlers[name] = cb;
			return () => undefined;
		};
		vi.stubGlobal("electronAPI", {
			onSmartEstimationEvent: on("event"),
			onSmartEstimationError: on("error"),
			onSmartEstimationComplete: on("complete"),
		});
		const off = setupSmartEstimationListeners();
		handlers.error("rate limited");
		expect(store().error).toBe("rate limited");
		handlers.complete({ points: 5 });
		expect(store().result).toEqual({ points: 5 });
		off();
	});
});

describe("dependency sentinel dialog", () => {
	it("opens from the menu and closes", () => {
		openDependencySentinelDialog();
		expect(useDependencySentinelStore.getState().isOpen).toBe(true);
		useDependencySentinelStore.getState().closeDialog();
		expect(useDependencySentinelStore.getState().isOpen).toBe(false);
		useDependencySentinelStore.getState().setIsDialogOpen(true);
		expect(useDependencySentinelStore.getState().isOpen).toBe(true);
	});
});
