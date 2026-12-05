/**
 * App Emulator store: one detection then one start at a time, a dialog that
 * keeps a running server, preview addresses forgotten when the server changes,
 * and IPC listeners registered once however many views ask for them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	openAppEmulatorDialog,
	setupAppEmulatorListeners,
	startAppEmulator,
	stopAppEmulator,
	useAppEmulatorStore,
} from "../app-emulator-store";

type Handler = (value?: unknown) => void;

const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const listenerNames = [
	"onAppEmulatorStatus",
	"onAppEmulatorReady",
	"onAppEmulatorOutput",
	"onAppEmulatorError",
	"onAppEmulatorStopped",
	"onAppEmulatorConfig",
];

function makeApi() {
	const api: Record<string, ReturnType<typeof vi.fn>> = {
		detectAppProject: vi.fn(),
		startAppEmulator: vi.fn(),
		stopAppEmulator: vi.fn().mockResolvedValue(undefined),
	};
	for (const name of listenerNames) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	return api;
}

let api: ReturnType<typeof makeApi>;
const store = () => useAppEmulatorStore.getState();
const config = { startCommand: "npm run dev", port: 5173 };

beforeEach(() => {
	api = makeApi();
	vi.stubGlobal("electronAPI", api);
	unsubscribed.length = 0;
	store().reset();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("starting", () => {
	it("detects the project, then starts what main detected", async () => {
		api.detectAppProject.mockResolvedValue({ success: true, data: config });
		api.startAppEmulator.mockResolvedValue({ success: true });
		await startAppEmulator("/repo");
		expect(api.detectAppProject).toHaveBeenCalledWith("/repo");
		expect(api.startAppEmulator).toHaveBeenCalledWith(config);
		expect(store()).toMatchObject({
			phase: "starting",
			config,
			status: "Starting: npm run dev",
		});
	});

	it("does nothing while a run is detecting, starting or running", async () => {
		for (const phase of ["detecting", "starting", "running"] as const) {
			store().setPhase(phase);
			await startAppEmulator("/repo");
		}
		expect(api.detectAppProject).not.toHaveBeenCalled();
	});

	it("shows why detection failed, or that nothing can run", async () => {
		api.detectAppProject.mockResolvedValueOnce({ success: false, error: "no access" });
		await startAppEmulator("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no access" });

		api.detectAppProject.mockResolvedValueOnce({ success: false });
		await startAppEmulator("/repo");
		expect(store().error).toBe("Detection failed");

		api.detectAppProject.mockResolvedValueOnce({ success: true, data: null });
		await startAppEmulator("/repo");
		expect(store().error).toBe("No runnable application detected in this project");
		expect(api.startAppEmulator).not.toHaveBeenCalled();
	});

	it("shows a start refusal, but not a duplicate start", async () => {
		api.detectAppProject.mockResolvedValue({ success: true, data: config });
		api.startAppEmulator.mockResolvedValueOnce({
			success: false,
			error: "Already starting — ignoring duplicate request",
		});
		await startAppEmulator("/repo");
		expect(store()).toMatchObject({ phase: "starting", error: null });

		api.startAppEmulator.mockResolvedValueOnce({ success: false, error: "port taken" });
		store().setPhase("idle");
		await startAppEmulator("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "port taken" });

		api.startAppEmulator.mockResolvedValueOnce({ success: false });
		store().setPhase("idle");
		await startAppEmulator("/repo");
		expect(store().error).toBe("Failed to start server");
	});

	it("turns a thrown call into an error", async () => {
		api.detectAppProject.mockRejectedValueOnce(new Error("bridge gone"));
		await startAppEmulator("/repo");
		expect(store().error).toBe("bridge gone");

		api.detectAppProject.mockRejectedValueOnce({});
		store().setPhase("idle");
		await startAppEmulator("/repo");
		expect(store().error).toBe("An unexpected error occurred");
	});

	it("stops the server, even when main cannot be reached", async () => {
		await stopAppEmulator();
		expect(api.stopAppEmulator).toHaveBeenCalledOnce();
		expect(store().phase).toBe("stopped");

		api.stopAppEmulator.mockRejectedValueOnce(new Error("gone"));
		store().setPhase("running");
		await stopAppEmulator();
		expect(store().phase).toBe("stopped");
	});
});

describe("the dialog", () => {
	it("opens on a clean slate for a task", () => {
		useAppEmulatorStore.setState({ phase: "error", error: "old", output: "x" });
		openAppEmulatorDialog("task-1");
		expect(store()).toMatchObject({
			isOpen: true,
			phase: "idle",
			error: null,
			output: "",
			taskId: "task-1",
		});
		openAppEmulatorDialog();
		expect(store().taskId).toBeNull();
	});

	it("reopens on a run in progress without resetting it", () => {
		useAppEmulatorStore.setState({ phase: "running", url: "http://localhost:5173" });
		store().openDialog("other");
		expect(store()).toMatchObject({
			isOpen: true,
			phase: "running",
			url: "http://localhost:5173",
			taskId: null,
		});
	});

	it("stops the server on close and resets, even without a bridge", () => {
		useAppEmulatorStore.setState({ isOpen: true, phase: "running" });
		store().closeDialog();
		expect(api.stopAppEmulator).toHaveBeenCalledOnce();
		expect(store()).toMatchObject({ isOpen: false, phase: "idle" });

		api.stopAppEmulator.mockImplementationOnce(() => {
			throw new Error("sync failure");
		});
		store().closeDialog();
		vi.stubGlobal("electronAPI", undefined);
		store().closeDialog();
		expect(store().isOpen).toBe(false);
	});
});

describe("preview addresses", () => {
	it("keeps one address per preview and forgets them for another server", () => {
		store().setUrl("http://localhost:3000");
		store().setPreviewUrl("task-a", "http://localhost:3000/a");
		store().setPreviewUrl("task-b", "http://localhost:3000/b");
		const before = store().previewUrls;
		store().setPreviewUrl("task-a", "http://localhost:3000/a");
		expect(store().previewUrls).toBe(before);

		store().setUrl("http://localhost:3000");
		expect(Object.keys(store().previewUrls)).toEqual(["task-a", "task-b"]);

		store().setPreviewUrl("task-a", null);
		expect(store().previewUrls).toEqual({ "task-b": "http://localhost:3000/b" });
		const after = store().previewUrls;
		store().setPreviewUrl("task-z", null);
		expect(store().previewUrls).toBe(after);

		store().setUrl("http://localhost:4000");
		expect(store().previewUrls).toEqual({});
	});

	it("keeps the last 50 000 characters of output", () => {
		store().appendOutput("first");
		store().appendOutput("second");
		expect(store().output).toBe("first\nsecond\n");
		store().appendOutput("x".repeat(60_000));
		expect(store().output).toHaveLength(50_000);
		expect(store().output.endsWith("x\n")).toBe(true);
	});
});

describe("listeners", () => {
	it("registers once for several views and unregisters with the last one", () => {
		const offA = setupAppEmulatorListeners();
		const offB = setupAppEmulatorListeners();
		expect(api.onAppEmulatorReady).toHaveBeenCalledOnce();
		offA();
		expect(unsubscribed).toEqual([]);
		offB();
		expect(unsubscribed.sort()).toEqual([...listenerNames].sort());
		// A late cleanup does not unregister twice.
		offB();
		expect(unsubscribed).toHaveLength(listenerNames.length);
	});

	it("follows the server through its events", () => {
		const off = setupAppEmulatorListeners();
		handlers.onAppEmulatorStatus("Installing");
		expect(store().status).toBe("Installing");
		handlers.onAppEmulatorConfig(config);
		expect(store().config).toEqual(config);
		handlers.onAppEmulatorReady("http://localhost:5173");
		expect(store()).toMatchObject({
			url: "http://localhost:5173",
			phase: "running",
			status: "Running at http://localhost:5173",
		});
		handlers.onAppEmulatorOutput("ready in 300 ms");
		expect(store().output).toBe("ready in 300 ms\n");
		handlers.onAppEmulatorStopped();
		expect(store()).toMatchObject({ phase: "stopped", status: "Server stopped" });
		handlers.onAppEmulatorError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		off();
	});

	it("ignores a stale stop while a retry detects or starts, or after an error", () => {
		const off = setupAppEmulatorListeners();
		for (const phase of ["error", "detecting", "starting"] as const) {
			store().setPhase(phase);
			handlers.onAppEmulatorStopped();
			expect(store().phase).toBe(phase);
		}
		off();
	});
});
