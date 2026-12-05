/**
 * Two per-task stores of the task panel, on their edges: the verification loop
 * (read, re-run, comparison with the base branch) and the brain (settings,
 * sync, rule decisions). Nothing is asked for a task that cannot be addressed,
 * a replaced or aborted request does not answer, a failure keeps the last
 * record, and clearing a task cancels what it waits for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
	fetchVerify: vi.fn(),
	runVerify: vi.fn(),
	compareVerify: vi.fn(),
	fetchBrainTask: vi.fn(),
	setBrainInstructionStatus: vi.fn(),
	fetchBrainSettings: vi.fn(),
	saveBrainSettings: vi.fn(),
	syncBrain: vi.fn(),
}));
vi.mock("../../lib/agent-tools-api", () => calls);

import { useBrainStore } from "../brain-store";
import { hasVerifyRecord, useVerifyStore } from "../verify-store";

const query = { projectDir: "/repo", specId: "001-a" };

/** A call whose answer the test gives later; it records the signal it got. */
function deferred() {
	let resolve: (v: unknown) => void = () => undefined;
	const signals: AbortSignal[] = [];
	const fn = (...args: unknown[]) => {
		signals.push(args[args.length - 1] as AbortSignal);
		return new Promise((r) => {
			resolve = r;
		});
	};
	return { fn, answer: (v: unknown) => resolve(v), signals };
}

beforeEach(() => {
	for (const fn of Object.values(calls)) fn.mockReset();
	useVerifyStore.setState({ byTask: {} });
	useBrainStore.setState({
		settings: null,
		settingsLoading: false,
		unavailable: false,
		error: null,
		errorDetail: null,
		saving: false,
		syncing: false,
		lastSync: null,
		byTask: {},
	});
});

describe("verification loop", () => {
	const store = () => useVerifyStore.getState();
	const entry = () => store().byTask.t1;

	it("asks nothing for a task without a spec", async () => {
		await store().load("t1", { projectDir: "/repo" });
		await store().run("t1", {});
		await store().compare("t1", { specId: "001-a" });
		expect(calls.fetchVerify).not.toHaveBeenCalled();
		expect(calls.runVerify).not.toHaveBeenCalled();
		expect(calls.compareVerify).not.toHaveBeenCalled();
		expect(store().byTask).toEqual({});
	});

	it("reads the record, re-runs it at an effort, and keeps it on a failure", async () => {
		calls.fetchVerify.mockResolvedValueOnce({ ok: true, data: { record: { status: "passed" }, settings: { on: true } } });
		await store().load("t1", { specDir: "/repo/.workpilot/specs/001-a" });
		expect(entry()).toMatchObject({ busy: null, error: null, data: { record: { status: "passed" } } });
		expect(hasVerifyRecord(entry())).toBe(true);

		calls.runVerify.mockResolvedValueOnce({ ok: false, error: "app did not start" });
		await store().run("t1", query, "high");
		expect(calls.runVerify).toHaveBeenCalledWith(query, { effort: "high" }, expect.any(AbortSignal));
		expect(entry()).toMatchObject({ busy: null, error: "app did not start", data: { record: { status: "passed" } } });

		calls.runVerify.mockResolvedValueOnce({ ok: false, error: "no app" });
		await store().run("t2", query);
		expect(store().byTask.t2).toMatchObject({ data: null, error: "no app" });
	});

	it("folds the comparison into the record and keeps the settings already read", async () => {
		calls.fetchVerify.mockResolvedValueOnce({ ok: true, data: { record: { status: "passed" }, settings: { on: true } } });
		await store().load("t1", query);
		calls.compareVerify.mockResolvedValueOnce({ ok: true, data: { record: { status: "passed", compare: { base: "develop" } } } });
		await store().compare("t1", query);
		expect(entry().data).toEqual({
			record: { status: "passed", compare: { base: "develop" } },
			settings: { on: true },
		});

		calls.compareVerify.mockResolvedValueOnce({ ok: true, data: {} });
		await store().compare("t2", query);
		expect(store().byTask.t2.data).toEqual({ record: null, settings: undefined });

		calls.compareVerify.mockResolvedValueOnce({ ok: false, error: "no base" });
		await store().compare("t1", query);
		expect(entry()).toMatchObject({ error: "no base", data: { settings: { on: true } } });
	});

	it("leaves the entry busy when its own request was aborted", async () => {
		calls.fetchVerify.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().load("t1", query);
		expect(entry().busy).toBe("loading");
		calls.runVerify.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().run("t1", query);
		expect(entry().busy).toBe("running");
		calls.compareVerify.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().compare("t1", query);
		expect(entry().busy).toBe("comparing");
	});

	it("drops the answer of a replaced request and of a cleared task", async () => {
		const first = deferred();
		calls.fetchVerify.mockImplementationOnce(first.fn).mockResolvedValueOnce({ ok: true, data: { record: { status: "new" } } });
		const a = store().load("t1", query);
		await store().load("t1", query);
		expect(first.signals[0].aborted).toBe(true);
		first.answer({ ok: true, data: { record: { status: "old" } } });
		await a;
		expect(entry().data).toEqual({ record: { status: "new" } });

		const runCall = deferred();
		const compareCall = deferred();
		calls.runVerify.mockImplementationOnce(runCall.fn);
		calls.compareVerify.mockImplementationOnce(compareCall.fn);
		const r = store().run("t2", query);
		const c = store().compare("t3", query);
		store().clear("t2");
		store().clear("t3");
		runCall.answer({ ok: true, data: { record: { status: "late" } } });
		compareCall.answer({ ok: true, data: { record: { status: "late" } } });
		await r;
		await c;
		expect(Object.keys(store().byTask)).toEqual(["t1"]);

		const before = store().byTask;
		store().clear("unknown");
		expect(store().byTask).toBe(before);
	});

	it("offers no tab for a record that is off or absent", () => {
		expect(hasVerifyRecord(undefined)).toBe(false);
		expect(hasVerifyRecord({ data: { record: { status: "disabled" } }, busy: null, error: null } as never)).toBe(false);
	});
});

describe("brain", () => {
	const store = () => useBrainStore.getState();

	it("reads the settings once, unless forced, and not at all where it is not offered", async () => {
		calls.fetchBrainSettings.mockResolvedValue({ ok: true, data: { settings: { vault: "/v" } } });
		await store().loadSettings();
		await store().loadSettings();
		expect(calls.fetchBrainSettings).toHaveBeenCalledTimes(1);
		await store().loadSettings(true);
		expect(calls.fetchBrainSettings).toHaveBeenCalledTimes(2);

		useBrainStore.setState({ settings: null, unavailable: true });
		await store().loadSettings();
		expect(calls.fetchBrainSettings).toHaveBeenCalledTimes(2);
	});

	it("syncs, then reads the settings again; a failed sync says why", async () => {
		calls.syncBrain.mockResolvedValueOnce({ ok: true, data: { pushed: 3 } });
		calls.fetchBrainSettings.mockResolvedValueOnce({ ok: true, data: { settings: { vault: "/v" } } });
		await expect(store().sync()).resolves.toBe(true);
		expect(store()).toMatchObject({ syncing: false, lastSync: { pushed: 3 }, settings: { vault: "/v" } });

		calls.syncBrain.mockResolvedValueOnce({ ok: false, error: "push refused", detail: "remote rejected" });
		await expect(store().sync()).resolves.toBe(false);
		expect(store()).toMatchObject({ syncing: false, error: "push refused", errorDetail: "remote rejected" });
		calls.syncBrain.mockResolvedValueOnce({ ok: false, error: "offline" });
		await store().sync();
		expect(store().errorDetail).toBeNull();
	});

	it("saves the settings, and shows where the brain still is after a refusal", async () => {
		calls.saveBrainSettings.mockResolvedValueOnce({ ok: false, error: "vault outside home", detail: "/etc" });
		calls.fetchBrainSettings.mockResolvedValueOnce({ ok: true, data: { settings: { vault: "/v" } } });
		await expect(store().saveSettings({ vault: "/etc" } as never)).resolves.toBe(false);
		expect(store()).toMatchObject({ saving: false, settings: { vault: "/v" }, error: "vault outside home", errorDetail: "/etc" });
		calls.saveBrainSettings.mockResolvedValueOnce({ ok: false, error: "locked" });
		calls.fetchBrainSettings.mockResolvedValueOnce({ ok: true, data: { settings: { vault: "/v" } } });
		await store().saveSettings({} as never);
		expect(store().errorDetail).toBeNull();

		calls.saveBrainSettings.mockResolvedValueOnce({ ok: true, data: { settings: { vault: "/w" } } });
		await expect(store().saveSettings({ vault: "/w" } as never)).resolves.toBe(true);
		expect(store()).toMatchObject({ saving: false, settings: { vault: "/w" }, error: null });
	});

	it("says why a rule decision failed and does not read the task again", async () => {
		calls.setBrainInstructionStatus.mockResolvedValueOnce({ ok: false, error: "note moved" });
		const args = { taskId: "t1", ...query };
		await expect(store().setInstructionStatus(args, "instructions/a.md", "retired")).resolves.toBe(false);
		expect(store().error).toBe("note moved");
		expect(calls.fetchBrainTask).not.toHaveBeenCalled();
	});

	it("keeps the task loading when its own request was aborted, and clears tasks", async () => {
		calls.fetchBrainTask.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().loadTask({ taskId: "t1", ...query });
		expect(store().byTask.t1.loading).toBe(true);

		const late = deferred();
		calls.fetchBrainTask.mockImplementationOnce(late.fn);
		const pending = store().loadTask({ taskId: "t1", ...query });
		store().clearTask("t1");
		expect(late.signals[0].aborted).toBe(true);
		late.answer({ ok: true, data: { learning: { notes: [] } } });
		await pending;
		expect(store().byTask).toEqual({});

		const before = store().byTask;
		store().clearTask("unknown");
		expect(store().byTask).toBe(before);
	});
});
