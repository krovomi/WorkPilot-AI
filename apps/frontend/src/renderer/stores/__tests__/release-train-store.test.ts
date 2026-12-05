/**
 * Release train page: the train file read with its metrics (which may fail on
 * their own), an approval tied to the file as read, runs that move and then
 * read the file again, notes, and live events from the page's own run only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReleaseTrainStore } from "../release-train-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useReleaseTrainStore.getState();
const view = (runs: Array<{ id: string; status: string }>) => ({
	view: { sha256: "abc", runs },
});

beforeEach(() => {
	api = {
		releaseTrainState: vi.fn().mockResolvedValue(view([])),
		releaseTrainMetrics: vi.fn().mockResolvedValue({ months: [{ month: "2026-11" }] }),
		approveReleaseTrain: vi.fn(),
		startReleaseTrain: vi.fn(),
		advanceReleaseTrain: vi.fn(),
		releaseTrainRun: vi.fn(),
		releaseTrainNotes: vi.fn(),
	};
	vi.stubGlobal("electronAPI", api);
	useReleaseTrainStore.setState({
		projectPath: "",
		loading: false,
		busy: false,
		state: null,
		run: null,
		live: null,
		notes: null,
		months: [],
		error: null,
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("reading the train", () => {
	it("needs a project", async () => {
		await store().load("");
		expect(api.releaseTrainState).not.toHaveBeenCalled();
	});

	it("shows the train, its months, and a run still in progress", async () => {
		api.releaseTrainState.mockResolvedValue(view([{ id: "r2", status: "running" }]));
		const run = store().load("/repo");
		expect(store().loading).toBe(true);
		await run;
		expect(store()).toMatchObject({
			projectPath: "/repo",
			loading: false,
			months: [{ month: "2026-11" }],
			run: { id: "r2" },
		});
	});

	it("does not reopen a finished run, and keeps one already on screen", async () => {
		api.releaseTrainState.mockResolvedValue(view([{ id: "r1", status: "done" }]));
		await store().load("/repo");
		expect(store().run).toBeNull();
		useReleaseTrainStore.setState({ run: { id: "r0" } as never });
		api.releaseTrainState.mockResolvedValue(view([{ id: "r3", status: "running" }]));
		await store().load("/repo");
		expect(store().run).toMatchObject({ id: "r0" });
	});

	it("forgets another project's run and notes", async () => {
		useReleaseTrainStore.setState({
			projectPath: "/old",
			run: { id: "r0" } as never,
			notes: {} as never,
			error: "x",
		});
		await store().load("/repo");
		expect(store()).toMatchObject({ run: null, notes: null, error: null });
	});

	it("reads the train even when its metrics cannot be read", async () => {
		api.releaseTrainMetrics.mockRejectedValue(new Error("no history"));
		await store().load("/repo");
		expect(store()).toMatchObject({ months: [], state: view([]), error: null });
	});

	it("shows why the train could not be read", async () => {
		api.releaseTrainState.mockRejectedValue(new Error("invalid train file"));
		await store().load("/repo");
		expect(store()).toMatchObject({ error: "invalid train file", loading: false });
		api.releaseTrainState.mockRejectedValue("denied");
		await store().load("/repo");
		expect(store().error).toBe("denied");
	});
});

describe("approval", () => {
	it("approves nothing before the train is read", async () => {
		await store().approve();
		expect(api.approveReleaseTrain).not.toHaveBeenCalled();
	});

	it("approves the file as read, and says when it changed since", async () => {
		await store().load("/repo");
		api.approveReleaseTrain.mockResolvedValueOnce(true);
		await store().approve();
		expect(api.approveReleaseTrain).toHaveBeenCalledWith("/repo", "abc");
		expect(store()).toMatchObject({ busy: false, error: null });

		api.approveReleaseTrain.mockResolvedValueOnce(false);
		await store().approve();
		expect(store().error).toBe("changed");
		expect(api.releaseTrainState).toHaveBeenCalledTimes(3);
	});

	it("shows why an approval failed", async () => {
		await store().load("/repo");
		api.approveReleaseTrain.mockRejectedValueOnce(new Error("locked"));
		await store().approve();
		// The train is read again after the attempt, which clears nothing.
		expect(store()).toMatchObject({ error: "locked", busy: false });
	});
});

describe("moving a run", () => {
	it("starts a run toward an environment and shows it", async () => {
		await store().load("/repo");
		api.startReleaseTrain.mockResolvedValue({ id: "r9", status: "running" });
		await store().start("staging", { express: true });
		expect(api.startReleaseTrain).toHaveBeenCalledWith({
			projectPath: "/repo",
			environment: "staging",
			express: true,
		});
		expect(store()).toMatchObject({ run: { id: "r9" }, busy: false, live: null });
		await store().start("prod");
		expect(api.startReleaseTrain).toHaveBeenLastCalledWith({ projectPath: "/repo", environment: "prod" });
	});

	it("acts only on the run on screen", async () => {
		await store().act("promote" as never);
		expect(api.advanceReleaseTrain).not.toHaveBeenCalled();

		await store().load("/repo");
		useReleaseTrainStore.setState({ run: { id: "r9" } as never });
		api.advanceReleaseTrain.mockResolvedValue({ id: "r9", status: "done" });
		await store().act("rollback" as never, "api");
		expect(api.advanceReleaseTrain).toHaveBeenCalledWith({
			projectPath: "/repo",
			runId: "r9",
			action: "rollback",
			target: "api",
		});
		expect(store().run).toMatchObject({ status: "done" });
	});

	it("keeps the run and shows why a move failed", async () => {
		await store().load("/repo");
		api.startReleaseTrain.mockRejectedValue(new Error("gate failed"));
		await store().start("prod");
		expect(store()).toMatchObject({ error: "gate failed", busy: false });
	});

	it("shows live events only while its own run moves", async () => {
		store().onEvent({ step: "deploy" } as never);
		expect(store().live).toBeNull();
		useReleaseTrainStore.setState({ busy: true });
		store().onEvent({ step: "deploy" } as never);
		expect(store().live).toEqual({ step: "deploy" });
	});
});

describe("runs and notes", () => {
	it("opens a past run, or says why it cannot", async () => {
		useReleaseTrainStore.setState({ projectPath: "/repo" });
		api.releaseTrainRun.mockResolvedValueOnce({ id: "r1" });
		await store().openRun("r1");
		expect(api.releaseTrainRun).toHaveBeenCalledWith("/repo", "r1");
		expect(store().run).toEqual({ id: "r1" });
		api.releaseTrainRun.mockRejectedValueOnce(new Error("unknown run"));
		await store().openRun("r2");
		expect(store()).toMatchObject({ run: { id: "r1" }, error: "unknown run" });
	});

	it("writes the notes, with or without AI", async () => {
		useReleaseTrainStore.setState({ projectPath: "/repo" });
		api.releaseTrainNotes.mockResolvedValueOnce({ markdown: "## 1.7.0" });
		const run = store().loadNotes(true);
		expect(store().busy).toBe(true);
		await run;
		expect(api.releaseTrainNotes).toHaveBeenCalledWith("/repo", true);
		expect(store()).toMatchObject({ notes: { markdown: "## 1.7.0" }, busy: false });
		api.releaseTrainNotes.mockRejectedValueOnce(new Error("no tags"));
		await store().loadNotes(false);
		expect(store()).toMatchObject({ error: "no tags", busy: false });
	});
});
