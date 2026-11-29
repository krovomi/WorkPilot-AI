/**
 * Offline mode, continued: what the page does when main fails (only for the
 * project still on screen), and routing rows added, refused and removed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOfflineModeStore } from "./offline-mode-store";

const catalog = {
	providers: { ollama: ["qwen2.5-coder:7b"], "lm-studio": [], "llama-cpp": [] },
	local: { ollama: true, lmStudio: false, llamaCpp: false },
	cachedAt: "",
	ttlSeconds: 900,
	fromCache: false,
	ageSeconds: 0,
};
const policy = () => ({
	version: 1,
	airgapStrict: true,
	defaultProvider: "ollama",
	history: [],
	routing: { coder: { provider: "ollama", model: "qwen2.5-coder:7b" } },
});
const api = {
	getOfflineStatus: vi.fn(),
	getOfflinePolicy: vi.fn(),
	getOfflineReport: vi.fn(),
	scanOfflineModels: vi.fn(),
	setOfflinePolicy: vi.fn(),
};
const store = () => useOfflineModeStore.getState();

/** A promise the test rejects later. */
function pending() {
	let reject: (e: unknown) => void = () => undefined;
	const promise = new Promise((_r, j) => {
		reject = j;
	});
	return { promise, reject: (e: unknown) => reject(e) };
}

beforeEach(() => {
	vi.resetAllMocks();
	vi.stubGlobal("electronAPI", api);
	useOfflineModeStore.setState({
		projectPath: "project",
		savedPolicy: null,
		policy: policy() as never,
		catalog: catalog as never,
		dirty: false,
		error: null,
		loading: false,
		saving: false,
		scanning: false,
	});
});

describe("failures", () => {
	it("shows a load failure for the project on screen only", async () => {
		api.getOfflineStatus.mockRejectedValueOnce(new Error("backend down"));
		await store().loadAll("project");
		expect(store()).toMatchObject({ error: "Error: backend down", loading: false });

		const late = pending();
		api.getOfflineStatus.mockReturnValueOnce(late.promise);
		const first = store().loadAll("old");
		api.getOfflineStatus.mockResolvedValue({});
		useOfflineModeStore.setState({ projectPath: "new", error: null });
		late.reject(new Error("late"));
		await first;
		expect(store().error).toBeNull();
	});

	it("scans only the project on screen and shows its failure", async () => {
		await store().scan("other");
		expect(api.scanOfflineModels).not.toHaveBeenCalled();

		api.scanOfflineModels.mockRejectedValueOnce("ollama unreachable");
		await store().refreshStatus("project");
		expect(api.scanOfflineModels).toHaveBeenCalledWith("project", true);
		expect(store()).toMatchObject({ error: "ollama unreachable", scanning: false });

		const late = pending();
		api.scanOfflineModels.mockReturnValueOnce(late.promise);
		const scan = store().scan("project");
		useOfflineModeStore.setState({ projectPath: "other", scanning: false, error: null });
		late.reject(new Error("late"));
		await scan;
		expect(store()).toMatchObject({ error: null, scanning: false });
	});

	it("saves only for the project on screen, and shows a save failure", async () => {
		await store().save("other");
		useOfflineModeStore.setState({ policy: null });
		await store().save("project");
		expect(api.setOfflinePolicy).not.toHaveBeenCalled();

		useOfflineModeStore.setState({ policy: policy() as never });
		api.setOfflinePolicy.mockRejectedValueOnce(new Error("read-only"));
		await store().save("project");
		expect(store()).toMatchObject({ error: "Error: read-only", saving: false });

		const late = pending();
		api.setOfflinePolicy.mockReturnValueOnce(late.promise);
		const save = store().save("project");
		useOfflineModeStore.setState({ projectPath: "other", error: null });
		late.reject(new Error("late"));
		await save;
		expect(store().error).toBeNull();
	});
});

describe("routing rows", () => {
	it("adds a row on the default provider, once, and not for a blank task", () => {
		store().addRoutingRow("  ");
		store().addRoutingRow("coder");
		expect(store().dirty).toBe(false);
		store().addRoutingRow("qa");
		expect(store().policy?.routing.qa).toEqual({ provider: "ollama", model: "qwen2.5-coder:7b" });
		expect(store().dirty).toBe(true);
	});

	it("removes a row", () => {
		store().removeRoutingRow("coder");
		expect(store().policy?.routing).toEqual({});
		expect(store().dirty).toBe(true);
	});

	it("changes nothing before a policy is read", () => {
		useOfflineModeStore.setState({ policy: null });
		store().addRoutingRow("qa");
		store().removeRoutingRow("coder");
		expect(store()).toMatchObject({ policy: null, dirty: false });
	});
});
