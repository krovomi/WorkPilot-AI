/**
 * Test generation: each request is handed to the service and answered with
 * success or the service's error message; the service's events reach the
 * main window while it is open.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	service: null as unknown as EventEmitter & Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../test-generation-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), {
		analyzeCoverage: vi.fn(),
		resolveDestination: vi.fn(),
		resolveLibraries: vi.fn(),
		addPackages: vi.fn(),
		generateUnitTests: vi.fn(),
		generateE2ETests: vi.fn(),
		generateTDDTests: vi.fn(),
		cancel: vi.fn(),
	}) as unknown as typeof h.service;
	return { testGenerationService: h.service };
});

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { setupTestGenerationHandlers } from "../test-generation-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
let win: ReturnType<typeof fakeWindow> | null;

beforeEach(() => {
	h.handlers.clear();
	h.service.removeAllListeners();
	for (const fn of Object.values(h.service)) if (vi.isMockFunction(fn)) fn.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	win = fakeWindow();
	setupTestGenerationHandlers(() => win as never);
});

describe("service events", () => {
	it("reach the open window on their own channel", () => {
		const events: [string, string][] = [
			["status", C.TEST_GENERATION_STATUS],
			["error", C.TEST_GENERATION_ERROR],
			["result", C.TEST_GENERATION_RESULT],
			["complete", C.TEST_GENERATION_COMPLETE],
			["progress", C.TEST_GENERATION_PROGRESS],
			["code", C.TEST_GENERATION_CODE],
		];
		for (const [event] of events) h.service.emit(event, `${event}-payload`);
		expect(win?.sent).toEqual(events.map(([event, channel]) => [channel, `${event}-payload`]));
	});

	it("are dropped while no window is open or it is destroyed", () => {
		const sent = win?.sent;
		win = null;
		for (const event of ["status", "error", "result", "complete", "progress", "code"]) h.service.emit(event, 1);
		win = fakeWindow();
		win.destroyed = true;
		for (const event of ["status", "error", "result", "complete", "progress", "code"]) h.service.emit(event, 1);
		expect(sent).toEqual([]);
		expect(win.sent).toEqual([]);
	});
});

describe("requests", () => {
	it("analyse coverage", async () => {
		await expect(
			call(C.TEST_GENERATION_ANALYZE_COVERAGE, { filePath: "a.ts", existingTestPath: "a.test.ts", projectPath: "/p" }),
		).resolves.toEqual({ success: true });
		expect(h.service.analyzeCoverage).toHaveBeenCalledWith("a.ts", "a.test.ts", "/p");
	});

	it("resolve where the tests go", async () => {
		h.service.resolveDestination.mockResolvedValue({ testDir: "/p/tests" });
		await expect(
			call(C.TEST_GENERATION_RESOLVE_DESTINATION, { filePath: "a.ts", projectPath: "/p", existingTestPath: "t" }),
		).resolves.toEqual({ success: true, destination: { testDir: "/p/tests" } });
		expect(h.service.resolveDestination).toHaveBeenCalledWith("a.ts", "/p", "t");
	});

	it("resolve the libraries, with no file and a language only when it is text", async () => {
		h.service.resolveLibraries.mockResolvedValue(["vitest"]);
		await expect(
			call(C.TEST_GENERATION_RESOLVE_LIBRARIES, { projectPath: "/p", selected: ["jest"], language: "ts" }),
		).resolves.toEqual({ success: true, libraries: ["vitest"] });
		await call(C.TEST_GENERATION_RESOLVE_LIBRARIES, { filePath: "b.cs", language: 3 });
		expect(h.service.resolveLibraries.mock.calls).toEqual([
			["", "/p", ["jest"], "ts"],
			["b.cs", undefined, undefined, undefined],
		]);
	});

	it("add packages and answer with the report and its review", async () => {
		h.service.addPackages.mockResolvedValue({ report: "added", review: { branch: "b" } });
		await expect(
			call(C.TEST_GENERATION_ADD_PACKAGES, { selected: ["xunit"], projectPath: "/p", testDir: "tests", filePath: "a.cs" }),
		).resolves.toEqual({ success: true, report: "added", review: { branch: "b" } });
		expect(h.service.addPackages).toHaveBeenCalledWith(["xunit"], "/p", "tests", "a.cs");
	});

	it("generate unit, E2E and TDD tests", async () => {
		await expect(
			call(C.TEST_GENERATION_GENERATE_UNIT, {
				filePath: "a.ts",
				existingTestPath: "t",
				coverageTarget: 80,
				projectPath: "/p",
				testDir: "tests",
				testLibraries: ["vitest"],
			}),
		).resolves.toEqual({ success: true });
		await expect(
			call(C.TEST_GENERATION_GENERATE_E2E, {
				userStory: "log in",
				targetModule: "auth",
				projectPath: "/p",
				testDir: "e2e",
				testLibraries: ["playwright"],
			}),
		).resolves.toEqual({ success: true });
		await expect(
			call(C.TEST_GENERATION_GENERATE_TDD, {
				description: "adds",
				language: "go",
				snippetType: "function",
				projectPath: "/p",
				testDir: "t",
				testLibraries: [],
			}),
		).resolves.toEqual({ success: true });
		expect(h.service.generateUnitTests).toHaveBeenCalledWith("a.ts", "t", 80, "/p", "tests", ["vitest"]);
		expect(h.service.generateE2ETests).toHaveBeenCalledWith("log in", "auth", "/p", "e2e", ["playwright"]);
		expect(h.service.generateTDDTests).toHaveBeenCalledWith("adds", "go", "function", "/p", "t", []);
	});

	it("cancel and say whether a generation was stopped", async () => {
		h.service.cancel.mockReturnValue(true);
		await expect(call(C.TEST_GENERATION_CANCEL)).resolves.toEqual({ success: true, cancelled: true });
	});

	it("answer the service's error, or an unknown error when it threw something else", async () => {
		const cases: [string, string][] = [
			[C.TEST_GENERATION_ANALYZE_COVERAGE, "analyzeCoverage"],
			[C.TEST_GENERATION_RESOLVE_DESTINATION, "resolveDestination"],
			[C.TEST_GENERATION_RESOLVE_LIBRARIES, "resolveLibraries"],
			[C.TEST_GENERATION_ADD_PACKAGES, "addPackages"],
			[C.TEST_GENERATION_GENERATE_UNIT, "generateUnitTests"],
			[C.TEST_GENERATION_GENERATE_E2E, "generateE2ETests"],
			[C.TEST_GENERATION_GENERATE_TDD, "generateTDDTests"],
			[C.TEST_GENERATION_CANCEL, "cancel"],
		];
		for (const [channel, method] of cases) {
			h.service[method].mockImplementationOnce(() => {
				throw new Error(`${method} failed`);
			});
			await expect(call(channel, {})).resolves.toEqual({ success: false, error: `${method} failed` });
			h.service[method].mockImplementationOnce(() => {
				throw "boom";
			});
			await expect(call(channel, {})).resolves.toEqual({ success: false, error: "Unknown error" });
		}
	});
});
