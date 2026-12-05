/**
 * @vitest-environment jsdom
 *
 * The dialog's store: it lists the project's orchestrations, launches one
 * (create, then start), and follows the main process's updates for the
 * project on screen only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MultiRepoOrchestration } from "../../../shared/types";

const loadProjects = vi.hoisted(() => vi.fn());
vi.mock("../project-store", () => ({ loadProjects }));

import {
	openMultiRepoDialog,
	setupMultiRepoListeners,
	useMultiRepoStore,
} from "../multi-repo-store";

function orchestration(id: string, projectId = "p1"): MultiRepoOrchestration {
	return {
		id,
		projectId,
		taskDescription: "Add auth",
		status: "pending",
		running: false,
		repos: [],
		dependencyGraph: { nodes: [], edges: [] },
		executionOrder: [],
		repoStates: [],
		breakingChanges: [],
		overallProgress: 0,
		createdAt: "",
		updatedAt: "",
	};
}

let emit: (o: MultiRepoOrchestration) => void = () => undefined;
const api = {
	listMultiRepoOrchestrations: vi.fn(),
	createMultiRepoOrchestration: vi.fn(),
	startMultiRepoOrchestration: vi.fn(),
	stopMultiRepoOrchestration: vi.fn(),
	onMultiRepoUpdated: (callback: (o: MultiRepoOrchestration) => void) => {
		emit = callback;
		return () => undefined;
	},
};
Object.defineProperty(window, "electronAPI", { value: api, writable: true, configurable: true });

beforeEach(() => {
	vi.clearAllMocks();
	useMultiRepoStore.setState({
		isDialogOpen: false,
		view: "list",
		projectId: null,
		orchestrations: [],
		activeId: null,
		pickedRepos: [],
		taskDescription: "",
		busy: false,
		error: null,
	});
});

describe("multi-repo store", () => {
	it("opens on the list, or on the form when there is nothing yet", async () => {
		api.listMultiRepoOrchestrations.mockResolvedValueOnce({ success: true, data: [] });
		await useMultiRepoStore.getState().openDialog("p1");
		expect(useMultiRepoStore.getState()).toMatchObject({ isDialogOpen: true, view: "new" });

		api.listMultiRepoOrchestrations.mockResolvedValueOnce({
			success: true,
			data: [orchestration("001-a")],
		});
		await useMultiRepoStore.getState().openDialog("p1");
		expect(useMultiRepoStore.getState().view).toBe("list");
	});

	it("launches: creates with the picked paths, shows it, starts it", async () => {
		useMultiRepoStore.setState({ projectId: "p1", view: "new", taskDescription: " Add auth " });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/api", name: "api" });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/web", name: "web" });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/web", name: "web" });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/web", name: "web" });
		api.createMultiRepoOrchestration.mockResolvedValue({
			success: true,
			data: orchestration("001-add-auth"),
		});
		api.startMultiRepoOrchestration.mockResolvedValue({ success: true });

		await useMultiRepoStore.getState().launch();

		expect(api.createMultiRepoOrchestration).toHaveBeenCalledWith("p1", {
			repos: [{ localPath: "/r/api" }, { localPath: "/r/web" }],
			taskDescription: "Add auth",
		});
		expect(api.startMultiRepoOrchestration).toHaveBeenCalledWith("p1", "001-add-auth");
		expect(loadProjects).toHaveBeenCalled();
		expect(useMultiRepoStore.getState()).toMatchObject({
			view: "detail",
			activeId: "001-add-auth",
			pickedRepos: [],
			busy: false,
			error: null,
		});
	});

	it("sends the engine picked in the form, and chains the editor's corrections", async () => {
		const trio = { provider: "openai", model: "gpt-5.5", effort: "medium" } as const;
		const engine = { spec: trio, planning: trio, coding: trio, qa: trio };
		useMultiRepoStore.setState({ projectId: "p1", view: "new", taskDescription: "Add auth" });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/api", name: "api" });
		useMultiRepoStore.getState().toggleRepo({ path: "/r/web", name: "web" });
		// A state action before any engine is seeded changes nothing.
		useMultiRepoStore.getState().setEngine((current) => ({ ...current, qa: trio }));
		expect(useMultiRepoStore.getState().engine).toBeNull();
		useMultiRepoStore.getState().setEngine(engine);
		useMultiRepoStore
			.getState()
			.setEngine((current) => ({ ...current, qa: { ...trio, effort: "high" } }));

		api.createMultiRepoOrchestration.mockResolvedValue({
			success: true,
			data: orchestration("001-add-auth"),
		});
		api.startMultiRepoOrchestration.mockResolvedValue({ success: true });
		await useMultiRepoStore.getState().launch();

		expect(api.createMultiRepoOrchestration).toHaveBeenCalledWith("p1", {
			repos: [{ localPath: "/r/api" }, { localPath: "/r/web" }],
			taskDescription: "Add auth",
			engine: { ...engine, qa: { ...trio, effort: "high" } },
		});
		expect(useMultiRepoStore.getState().engine).toBeNull();
	});

	it("keeps the form and shows the refusal when creation fails", async () => {
		useMultiRepoStore.setState({ projectId: "p1", view: "new", taskDescription: "t" });
		api.createMultiRepoOrchestration.mockResolvedValue({
			success: false,
			error: "errors.repoNotAllowed",
		});
		await useMultiRepoStore.getState().launch();
		expect(api.startMultiRepoOrchestration).not.toHaveBeenCalled();
		expect(useMultiRepoStore.getState()).toMatchObject({
			view: "new",
			error: "errors.repoNotAllowed",
			busy: false,
		});
	});

	it("follows updates of the project on screen, not of the others", () => {
		useMultiRepoStore.setState({ projectId: "p1", orchestrations: [orchestration("001-a")] });
		setupMultiRepoListeners();
		emit({ ...orchestration("001-a"), status: "executing", running: true });
		emit(orchestration("002-b"));
		emit(orchestration("009-other", "p2"));
		const { orchestrations } = useMultiRepoStore.getState();
		expect(orchestrations.map((o) => [o.id, o.status])).toEqual([
			["002-b", "pending"],
			["001-a", "executing"],
		]);
	});
});

describe("multi-repo store, navigation and runs", () => {
	const store = () => useMultiRepoStore.getState();

	it("drops the list of a project the dialog left meanwhile", async () => {
		let answer: (v: unknown) => void = () => undefined;
		api.listMultiRepoOrchestrations.mockReturnValueOnce(
			new Promise((r) => {
				answer = r;
			}),
		);
		openMultiRepoDialog("p1");
		api.listMultiRepoOrchestrations.mockResolvedValueOnce({ success: false });
		await store().openDialog("p2");
		answer({ success: true, data: [orchestration("001-a")] });
		await vi.waitFor(() => expect(api.listMultiRepoOrchestrations).toHaveBeenCalledTimes(2));
		expect(store()).toMatchObject({ projectId: "p2", orchestrations: [], view: "new" });
	});

	it("moves between the list, the form and a run, and closes", () => {
		useMultiRepoStore.setState({ isDialogOpen: true, error: "errors.x", taskDescription: "draft" });
		store().showDetail("001-a");
		expect(store()).toMatchObject({ view: "detail", activeId: "001-a", error: null });
		store().showList();
		expect(store()).toMatchObject({ view: "list", activeId: null });
		store().setTaskDescription("Add auth");
		store().showNew();
		expect(store()).toMatchObject({ view: "new", taskDescription: "", pickedRepos: [] });
		store().closeDialog();
		expect(store().isDialogOpen).toBe(false);
	});

	it("launches nothing without a project", async () => {
		await store().launch();
		expect(api.createMultiRepoOrchestration).not.toHaveBeenCalled();
	});

	it("shows why a created run did not start", async () => {
		useMultiRepoStore.setState({ projectId: "p1" });
		api.createMultiRepoOrchestration.mockResolvedValue({ success: true, data: orchestration("001-a") });
		api.startMultiRepoOrchestration.mockResolvedValueOnce({ success: false, error: "errors.busy" });
		await store().launch();
		expect(store()).toMatchObject({ error: "errors.busy", view: "detail", busy: false });
		api.startMultiRepoOrchestration.mockResolvedValueOnce({ success: false });
		await store().launch();
		expect(store().error).toBe("errors.startFailed");
	});

	it("starts and stops a run of the project on screen only", async () => {
		await store().start("001-a");
		await store().stop("001-a");
		expect(api.startMultiRepoOrchestration).not.toHaveBeenCalled();
		expect(api.stopMultiRepoOrchestration).not.toHaveBeenCalled();

		useMultiRepoStore.setState({ projectId: "p1" });
		api.startMultiRepoOrchestration.mockResolvedValueOnce({ success: true });
		await store().start("001-a");
		expect(store().error).toBeNull();
		api.startMultiRepoOrchestration.mockResolvedValueOnce({ success: false, error: "errors.conflict" });
		await store().start("001-a");
		expect(store().error).toBe("errors.conflict");
		api.startMultiRepoOrchestration.mockResolvedValueOnce({ success: false });
		await store().start("001-a");
		expect(store().error).toBe("errors.startFailed");
		await store().stop("001-a");
		expect(api.stopMultiRepoOrchestration).toHaveBeenCalledWith("p1", "001-a");
	});

	it("has nothing to follow without the update channel", () => {
		const saved = api.onMultiRepoUpdated;
		(api as { onMultiRepoUpdated?: unknown }).onMultiRepoUpdated = undefined;
		expect(() => setupMultiRepoListeners()()).not.toThrow();
		api.onMultiRepoUpdated = saved;
	});
});
