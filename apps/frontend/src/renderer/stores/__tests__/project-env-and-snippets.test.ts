/**
 * Two small renderer stores on their edges. Project environment: a failed
 * read empties the config and says why, unless a newer read replaced it, and
 * a config can be set from outside a component. Context-aware snippets: the
 * form keeps its inputs, a cancel survives a missing preload, and a running
 * generation is not reset under the person's feet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cancelSnippetGeneration,
	resetSnippetRun,
	useContextAwareSnippetsStore,
} from "../context-aware-snippets-store";
import { loadProjectEnvConfig, setProjectEnvConfig, useProjectEnvStore } from "../project-env-store";

let api: Record<string, unknown>;

beforeEach(() => {
	api = { getProjectEnv: vi.fn() };
	vi.stubGlobal("electronAPI", api);
	useProjectEnvStore.setState({ envConfig: null, projectId: null, isLoading: false, error: null, currentRequestId: 0 });
	useContextAwareSnippetsStore.getState().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("project environment", () => {
	const getProjectEnv = () => api.getProjectEnv as ReturnType<typeof vi.fn>;

	it("empties the config and says why a read failed", async () => {
		useProjectEnvStore.setState({ envConfig: { a: 1 } as never, projectId: "p1" });
		getProjectEnv().mockRejectedValueOnce(new Error("unreadable .env"));
		await expect(loadProjectEnvConfig("p1")).resolves.toBeNull();
		expect(useProjectEnvStore.getState()).toMatchObject({ envConfig: null, error: "unreadable .env", isLoading: false });
		getProjectEnv().mockRejectedValueOnce("gone");
		await loadProjectEnvConfig("p1");
		expect(useProjectEnvStore.getState().error).toBe("Unknown error");
	});

	it("drops the failure of a read a newer one replaced", async () => {
		let fail: (e: unknown) => void = () => undefined;
		getProjectEnv()
			.mockReturnValueOnce(
				new Promise((_r, reject) => {
					fail = reject;
				}),
			)
			.mockResolvedValueOnce({ success: true, data: { b: 2 } });
		const first = loadProjectEnvConfig("p1");
		await loadProjectEnvConfig("p2");
		fail(new Error("late"));
		await expect(first).resolves.toBeNull();
		expect(useProjectEnvStore.getState()).toMatchObject({ envConfig: { b: 2 }, projectId: "p2", error: null, isLoading: false });
	});

	it("takes a config set from outside a component", () => {
		useProjectEnvStore.setState({ error: "old" });
		setProjectEnvConfig("p3", { c: 3 } as never);
		expect(useProjectEnvStore.getState()).toMatchObject({ envConfig: { c: 3 }, projectId: "p3", error: null });
	});
});

describe("context-aware snippets", () => {
	const store = () => useContextAwareSnippetsStore.getState();

	it("keeps the form inputs and the phase it is given", () => {
		store().setSnippetType("hook" as never);
		store().setDescription("a debounce hook");
		store().setLanguage("typescript");
		store().setAutoDetectLanguage(false);
		store().setPhase("complete" as never);
		expect(store()).toMatchObject({
			snippetType: "hook",
			description: "a debounce hook",
			language: "typescript",
			autoDetectLanguage: false,
			phase: "complete",
		});
	});

	it("goes back to the form on cancel, even without a preload", () => {
		api.cancelSnippetGeneration = () => {
			throw new Error("no preload");
		};
		store().setDescription("kept");
		useContextAwareSnippetsStore.setState({ phase: "generating" });
		cancelSnippetGeneration();
		expect(store()).toMatchObject({ phase: "idle", description: "kept" });
	});

	it("ignores a cancel the main process refuses", async () => {
		const refused = Promise.reject(new Error("not running"));
		api.cancelSnippetGeneration = vi.fn(() => refused);
		useContextAwareSnippetsStore.setState({ phase: "generating" });
		cancelSnippetGeneration();
		await expect(refused.catch(() => "handled")).resolves.toBe("handled");
		expect(store().phase).toBe("idle");
	});

	it("does not reset a running generation", () => {
		useContextAwareSnippetsStore.setState({ phase: "generating", status: "context" as never });
		resetSnippetRun();
		expect(store().phase).toBe("generating");
	});
});
