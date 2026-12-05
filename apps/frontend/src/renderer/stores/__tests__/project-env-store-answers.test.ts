/**
 * Project environment: a read the main process answers (with a config or a
 * refusal) lands only if no newer read replaced it, and closing a project
 * forgets its config.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearProjectEnvConfig, loadProjectEnvConfig, useProjectEnvStore } from "../project-env-store";

const getProjectEnv = vi.fn();
const state = () => useProjectEnvStore.getState();

beforeEach(() => {
	getProjectEnv.mockReset();
	vi.stubGlobal("electronAPI", { getProjectEnv });
	useProjectEnvStore.setState({ envConfig: null, projectId: null, isLoading: false, error: null, currentRequestId: 0 });
});

afterEach(() => vi.unstubAllGlobals());

describe("loadProjectEnvConfig", () => {
	it("keeps the config it read", async () => {
		getProjectEnv.mockResolvedValue({ success: true, data: { a: 1 } });
		await expect(loadProjectEnvConfig("p1")).resolves.toEqual({ a: 1 });
		expect(state()).toMatchObject({ envConfig: { a: 1 }, projectId: "p1", isLoading: false, currentRequestId: 1 });
	});

	it("says why the main process refused, or that it gave no reason", async () => {
		getProjectEnv.mockResolvedValueOnce({ success: false, error: "no .env" });
		await expect(loadProjectEnvConfig("p1")).resolves.toBeNull();
		expect(state()).toMatchObject({ envConfig: null, projectId: "p1", error: "no .env" });
		getProjectEnv.mockResolvedValueOnce({ success: true });
		await loadProjectEnvConfig("p1");
		expect(state().error).toBe("Failed to load environment config");
	});

	it("drops an answer a newer read replaced, and leaves the loading to that read", async () => {
		let answer: (v: unknown) => void = () => undefined;
		getProjectEnv
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answer = resolve;
				}),
			)
			.mockReturnValueOnce(new Promise(() => undefined));
		const first = loadProjectEnvConfig("p1");
		void loadProjectEnvConfig("p2");
		answer({ success: true, data: { old: true } });
		await expect(first).resolves.toBeNull();
		expect(state()).toMatchObject({ envConfig: null, isLoading: true, currentRequestId: 2 });
	});
});

describe("clearProjectEnvConfig", () => {
	it("forgets the project, its config and its error", () => {
		useProjectEnvStore.setState({ envConfig: { a: 1 } as never, projectId: "p1", error: "x" });
		clearProjectEnvConfig();
		expect(state()).toMatchObject({ envConfig: null, projectId: null, error: null });
	});
});
