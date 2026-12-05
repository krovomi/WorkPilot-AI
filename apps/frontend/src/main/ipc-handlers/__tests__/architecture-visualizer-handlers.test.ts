/**
 * Architecture visualizer: requests go to the service and answer success or
 * its error; a task's delta record and a map artifact are read only inside a
 * project, a missing one is said plainly, an oversized one is refused; the
 * service's events reach the main window while it is open.
 */
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	root: "",
	service: null as unknown as import("node:events").EventEmitter & {
		busy: boolean;
		map: ReturnType<typeof vi.fn>;
		doctor: ReturnType<typeof vi.fn>;
		delta: ReturnType<typeof vi.fn>;
		cancel: ReturnType<typeof vi.fn>;
	},
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../architecture-visualizer-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), {
		busy: false,
		map: vi.fn(),
		doctor: vi.fn(),
		delta: vi.fn(),
		cancel: vi.fn(),
	});
	return { architectureVisualizerService: h.service };
});
vi.mock("../../security/renderer-path", () => ({
	resolveInProject: (p: unknown) => (typeof p === "string" && p.startsWith(h.root) ? p : null),
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import {
	registerArchitectureVisualizerHandlers,
	setupArchitectureVisualizerEventForwarding,
} from "../architecture-visualizer-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
h.root = mkdtempSync(path.join(tmpdir(), "archviz-"));
afterAll(() => rmSync(h.root, { recursive: true, force: true }));
let win: ReturnType<typeof fakeWindow> | null;

beforeEach(() => {
	h.handlers.clear();
	h.service.removeAllListeners();
	for (const fn of [h.service.map, h.service.doctor, h.service.delta, h.service.cancel]) fn.mockReset();
	h.service.busy = false;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerArchitectureVisualizerHandlers();
	win = fakeWindow();
	setupArchitectureVisualizerEventForwarding(() => win as never);
});

describe("architecture requests", () => {
	it("generate, regenerate a delta and cancel through the service", async () => {
		await expect(call(C.ARCHITECTURE_VISUALIZER_GENERATE, { projectDir: "/p" })).resolves.toEqual({ success: true });
		await expect(call(C.ARCHITECTURE_DELTA_REGENERATE, { specDir: "/p/s" })).resolves.toEqual({ success: true });
		h.service.cancel.mockReturnValue(true);
		await expect(call(C.ARCHITECTURE_VISUALIZER_CANCEL)).resolves.toEqual({ success: true, cancelled: true });
		expect(h.service.map).toHaveBeenCalledWith({ projectDir: "/p" });
		expect(h.service.delta).toHaveBeenCalledWith({ specDir: "/p/s" });
	});

	it("check the tools and say whether a generation still runs", async () => {
		h.service.doctor.mockResolvedValue({ ok: true });
		h.service.busy = true;
		await expect(call(C.ARCHITECTURE_VISUALIZER_DOCTOR, "/p")).resolves.toEqual({
			success: true,
			data: { ok: true, running: true },
		});
		expect(h.service.doctor).toHaveBeenCalledWith("/p");
	});

	it("answer the service's error, or an unknown error when it threw something else", async () => {
		const cases: [string, "map" | "doctor" | "delta" | "cancel"][] = [
			[C.ARCHITECTURE_VISUALIZER_GENERATE, "map"],
			[C.ARCHITECTURE_VISUALIZER_DOCTOR, "doctor"],
			[C.ARCHITECTURE_DELTA_REGENERATE, "delta"],
			[C.ARCHITECTURE_VISUALIZER_CANCEL, "cancel"],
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

describe("architecture delta record", () => {
	it("is read from the task's folder, and is nothing when never mapped or outside a project", async () => {
		const spec = path.join(h.root, "spec-1");
		mkdirSync(path.join(spec, "architecture"), { recursive: true });
		writeFileSync(path.join(spec, "architecture", "delta.status.json"), '{"state":"done"}');
		await expect(call(C.ARCHITECTURE_DELTA_READ, spec)).resolves.toEqual({ success: true, data: { state: "done" } });
		await expect(call(C.ARCHITECTURE_DELTA_READ, path.join(h.root, "never-mapped"))).resolves.toEqual({
			success: true,
			data: null,
		});
		await expect(call(C.ARCHITECTURE_DELTA_READ, "/etc")).resolves.toEqual({ success: true, data: null });
	});

	it("answers an unreadable record as a failure", async () => {
		const spec = path.join(h.root, "spec-bad");
		mkdirSync(path.join(spec, "architecture"), { recursive: true });
		writeFileSync(path.join(spec, "architecture", "delta.status.json"), "{oops");
		await expect(call(C.ARCHITECTURE_DELTA_READ, spec)).resolves.toMatchObject({ success: false });
	});
});

describe("architecture artifact", () => {
	it("is handed as a file URL when it is in a project and not too large", async () => {
		const file = path.join(h.root, "map.html");
		writeFileSync(file, "<html></html>");
		await expect(call(C.ARCHITECTURE_ARTIFACT_READ, file)).resolves.toEqual({
			success: true,
			data: { url: pathToFileURL(file).toString() },
		});
	});

	it("is refused outside a project, when deleted, when too large or not readable", async () => {
		const gone = { success: false, error: "the artifact is no longer on disk" };
		await expect(call(C.ARCHITECTURE_ARTIFACT_READ, "/etc/passwd")).resolves.toEqual(gone);
		await expect(call(C.ARCHITECTURE_ARTIFACT_READ, path.join(h.root, "deleted.html"))).resolves.toEqual(gone);
		const big = path.join(h.root, "big.html");
		writeFileSync(big, "");
		truncateSync(big, 25 * 1024 * 1024);
		await expect(call(C.ARCHITECTURE_ARTIFACT_READ, big)).resolves.toEqual({
			success: false,
			error: "artifact is 25 MB, refusing to load",
		});
		await expect(call(C.ARCHITECTURE_ARTIFACT_READ, `${h.root}/bad\0name`)).resolves.toMatchObject({
			success: false,
		});
	});
});

describe("service events", () => {
	it("reach the open window on their own channel, and are dropped without one", () => {
		const events: [string, string][] = [
			["status", C.ARCHITECTURE_VISUALIZER_STATUS],
			["stream-chunk", C.ARCHITECTURE_VISUALIZER_STREAM_CHUNK],
			["error", C.ARCHITECTURE_VISUALIZER_ERROR],
			["complete", C.ARCHITECTURE_VISUALIZER_COMPLETE],
			["delta-status", C.ARCHITECTURE_DELTA_STATUS],
		];
		for (const [event] of events) h.service.emit(event, event);
		expect(win?.sent).toEqual(events.map(([event, channel]) => [channel, event]));
		const sent = win?.sent;
		win = null;
		h.service.emit("status", "x");
		win = fakeWindow();
		win.destroyed = true;
		h.service.emit("status", "x");
		expect(sent).toHaveLength(5);
		expect(win.sent).toEqual([]);
	});
});
