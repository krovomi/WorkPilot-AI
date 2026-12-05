/**
 * Code migration page: an analysis (dry run, never a write) from a non-empty
 * description, phases read from the runner's status lines, and a Kanban task
 * created from the same description to make the change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createTask = vi.fn();
vi.mock("../task-store", () => ({ createTask: (...a: unknown[]) => createTask(...a) }));

import {
	cancelCodeMigration,
	createMigrationTask,
	setupCodeMigrationListeners,
	startCodeMigration,
	useCodeMigrationStore,
} from "../code-migration-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const listenerNames = [
	"onCodeMigrationStreamChunk",
	"onCodeMigrationStatus",
	"onCodeMigrationError",
	"onCodeMigrationComplete",
	"onCodeMigrationTaskProgress",
];

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useCodeMigrationStore.getState();

beforeEach(() => {
	api = { startCodeMigration: vi.fn(), cancelCodeMigration: vi.fn() };
	for (const name of listenerNames) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	vi.stubGlobal("window", { electronAPI: api });
	store().reset();
	createTask.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

describe("starting an analysis", () => {
	it("needs a description", () => {
		store().setMigrationDescription("   ");
		startCodeMigration("/repo");
		expect(api.startCodeMigration).not.toHaveBeenCalled();
		expect(store().phase).toBe("idle");
	});

	it("asks for a dry run with the chosen model and clears the last run", () => {
		useCodeMigrationStore.setState({
			streamingOutput: "old",
			error: "old",
			result: { ok: true } as never,
			taskProgress: { current: 1, total: 2, file: "a" },
		});
		store().setMigrationDescription("React 18 to 19");
		store().setModel("sonnet");
		store().setThinkingLevel("high");
		startCodeMigration("/repo");
		expect(api.startCodeMigration).toHaveBeenCalledWith({
			projectDir: "/repo",
			migrationDescription: "React 18 to 19",
			model: "sonnet",
			thinkingLevel: "high",
			dryRun: true,
		});
		expect(store()).toMatchObject({
			phase: "analyzing",
			streamingOutput: "",
			error: null,
			result: null,
			taskProgress: null,
		});
	});

	it("goes back to idle on cancel", () => {
		store().setPhase("executing");
		cancelCodeMigration();
		expect(api.cancelCodeMigration).toHaveBeenCalledOnce();
		expect(store().phase).toBe("idle");
	});
});

describe("the dashboard", () => {
	it("opens, and closes on a clean result but keeps the description", () => {
		store().openDashboard();
		store().setMigrationDescription("Vue 2 to 3");
		useCodeMigrationStore.setState({ phase: "error", error: "x", streamingOutput: "y" });
		store().closeDashboard();
		expect(store()).toMatchObject({
			isOpen: false,
			phase: "idle",
			error: null,
			streamingOutput: "",
			migrationDescription: "Vue 2 to 3",
		});
	});
});

describe("runner events", () => {
	it.each([
		["Phase 1: reading the code", "analyzing"],
		["Analyzing imports", "analyzing"],
		["Phase 2 started", "planning"],
		["Building the plan", "planning"],
		["Phase 3", "executing"],
		["Executing step 4", "executing"],
		["Validating the build", "validating"],
	])("reads %j as the %s phase", (status, phase) => {
		const off = setupCodeMigrationListeners();
		handlers.onCodeMigrationStatus(status);
		expect(store()).toMatchObject({ status, phase });
		off();
	});

	it("keeps the phase for a status line it does not recognise", () => {
		const off = setupCodeMigrationListeners();
		store().setPhase("planning");
		handlers.onCodeMigrationStatus("Waiting for the model");
		expect(store()).toMatchObject({ status: "Waiting for the model", phase: "planning" });
		off();
	});

	it("streams output, progress, the result and errors, then unsubscribes", () => {
		const off = setupCodeMigrationListeners();
		handlers.onCodeMigrationStreamChunk("a");
		handlers.onCodeMigrationStreamChunk("b");
		expect(store().streamingOutput).toBe("ab");
		handlers.onCodeMigrationTaskProgress({ current: 2, total: 5, file: "x.ts" });
		expect(store().taskProgress).toEqual({ current: 2, total: 5, file: "x.ts" });
		handlers.onCodeMigrationComplete({ summary: "done" });
		expect(store()).toMatchObject({ phase: "complete", result: { summary: "done" } });
		handlers.onCodeMigrationError("model refused");
		expect(store()).toMatchObject({ phase: "error", error: "model refused" });
		off();
		expect(unsubscribed.sort()).toEqual([...listenerNames].sort());
	});
});

describe("making the change", () => {
	it("says whether the Kanban task was created", async () => {
		createTask.mockResolvedValueOnce({ id: "t1" });
		await expect(createMigrationTask("p1", "Migrate", "React 19")).resolves.toBe(true);
		expect(createTask).toHaveBeenCalledWith("p1", "Migrate", "React 19");
		createTask.mockResolvedValueOnce(null);
		await expect(createMigrationTask("p1", "Migrate", "React 19")).resolves.toBe(false);
	});
});
