/**
 * Context Mesh: the mesh files live in `~/.workpilot/context_mesh`; each
 * handler reads them, edits one record, writes them back, and says when
 * nothing was saved. Service events reach the window until cleanup.
 */
import { EventEmitter } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const home = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const p = await import("node:path");
	return { dir: fs.mkdtempSync(p.join(os.tmpdir(), "mesh-home-")) };
});
vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	const homedir = () => home.dir;
	return { ...actual, default: { ...actual, homedir }, homedir };
});

const fsFaults = vi.hoisted(() => ({ failMeshWrites: false }));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const writeFileSync = ((file: string, ...rest: unknown[]) => {
		if (fsFaults.failMeshWrites && String(file).includes("context_mesh")) {
			throw new Error("EACCES");
		}
		return (actual.writeFileSync as (...a: unknown[]) => void)(file, ...rest);
	}) as typeof actual.writeFileSync;
	return { ...actual, default: { ...actual, writeFileSync }, writeFileSync };
});

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const listeners = new Map<string, (...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
			handlers.set(channel, fn),
		on: (channel: string, fn: (...args: unknown[]) => unknown) =>
			listeners.set(channel, fn),
	},
}));

const service = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../context-mesh-service", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	const emitter = new Emitter() as InstanceType<typeof Emitter> & {
		execute: ReturnType<typeof vi.fn>;
		cancel: ReturnType<typeof vi.fn>;
	};
	emitter.execute = vi.fn();
	emitter.cancel = vi.fn(() => true);
	service.current = emitter;
	return { contextMeshService: emitter };
});

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerContextMeshHandlers } from "../context-mesh-handlers";

const MESH = path.join(home.dir, ".workpilot", "context_mesh");
const meshService = () =>
	service.current as EventEmitter & {
		execute: ReturnType<typeof vi.fn>;
		cancel: ReturnType<typeof vi.fn>;
	};

const send = vi.fn();
const window = {
	isDestroyed: () => false,
	webContents: { isDestroyed: () => false, send },
};

function call(channel: string, ...args: unknown[]) {
	return handlers.get(channel)?.({}, ...args);
}
function seed(file: string, content: unknown) {
	mkdirSync(MESH, { recursive: true });
	writeFileSync(
		path.join(MESH, file),
		typeof content === "string" ? content : JSON.stringify(content),
		"utf-8",
	);
}
function stored(file: string) {
	return JSON.parse(readFileSync(path.join(MESH, file), "utf-8"));
}

let cleanup: () => void = () => undefined;
beforeEach(() => {
	cleanup();
	rmSync(path.join(home.dir, ".workpilot"), { recursive: true, force: true });
	handlers.clear();
	listeners.clear();
	send.mockClear();
	meshService().execute.mockClear();
	cleanup = registerContextMeshHandlers(() => window as never);
});
afterAll(() => {
	cleanup();
	rmSync(home.dir, { recursive: true, force: true });
});

describe("projects", () => {
	it("lists nothing before the first registration", async () => {
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PROJECTS)).resolves.toEqual({
			success: true,
			data: [],
		});
	});

	it("registers a project once, with the stack its files show", async () => {
		const project = mkdtempSync(path.join(tmpdir(), "mesh-project-"));
		try {
			for (const file of ["package.json", "requirements.txt", "pyproject.toml"]) {
				writeFileSync(path.join(project, file), "", "utf-8");
			}
			const first = (await call(
				IPC_CHANNELS.CONTEXT_MESH_REGISTER_PROJECT,
				project,
			)) as { success: boolean; data: Record<string, unknown> };
			expect(first.success).toBe(true);
			expect(first.data).toMatchObject({
				project_path: project,
				project_name: path.basename(project),
				tech_stack: ["node", "python"],
			});
			const again = await call(IPC_CHANNELS.CONTEXT_MESH_REGISTER_PROJECT, project);
			expect(again).toMatchObject({ message: "Project already registered" });
			expect(stored("projects.json").projects).toHaveLength(1);

			await expect(
				call(IPC_CHANNELS.CONTEXT_MESH_UNREGISTER_PROJECT, project),
			).resolves.toEqual({ success: true });
			expect(stored("projects.json").projects).toEqual([]);
		} finally {
			rmSync(project, { recursive: true, force: true });
		}
	});

	it("reads an unreadable file as empty and a file without its list as an error", async () => {
		seed("projects.json", "{not json");
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PROJECTS)).resolves.toEqual({
			success: true,
			data: [],
		});
		seed("projects.json", {});
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PROJECTS)).resolves.toEqual({
			success: true,
			data: [],
		});
		await call(IPC_CHANNELS.CONTEXT_MESH_UNREGISTER_PROJECT, "/x");
		expect(stored("projects.json")).toEqual({ projects: [] });
		seed("projects.json", {});
		await call(IPC_CHANNELS.CONTEXT_MESH_REGISTER_PROJECT, "/nowhere/app");
		expect(stored("projects.json").projects).toMatchObject([
			{ project_path: "/nowhere/app", tech_stack: [] },
		]);
		seed("projects.json", "null");
		for (const channel of [
			IPC_CHANNELS.CONTEXT_MESH_GET_PROJECTS,
			IPC_CHANNELS.CONTEXT_MESH_REGISTER_PROJECT,
			IPC_CHANNELS.CONTEXT_MESH_UNREGISTER_PROJECT,
		]) {
			await expect(call(channel, "/x")).resolves.toMatchObject({ success: false });
		}
	});

	it("says so when the mesh folder cannot be written", async () => {
		writeFileSync(path.join(home.dir, ".workpilot"), "a file", "utf-8");
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_REGISTER_PROJECT, "/nowhere/app"),
		).resolves.toEqual({ success: false, error: "Could not save the context mesh" });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UNREGISTER_PROJECT, "/nowhere/app"),
		).resolves.toEqual({ success: false, error: "Could not save the context mesh" });
	});
});

describe("patterns and handbook", () => {
	it("deletes a known pattern and refuses an unknown one", async () => {
		seed("patterns.json", { patterns: [{ pattern_id: "p1" }, { pattern_id: "p2" }] });
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PATTERNS)).resolves.toEqual({
			success: true,
			data: [{ pattern_id: "p1" }, { pattern_id: "p2" }],
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_PATTERN, "p1"),
		).resolves.toEqual({ success: true });
		expect(stored("patterns.json").patterns).toEqual([{ pattern_id: "p2" }]);
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_PATTERN, "p9"),
		).resolves.toEqual({ success: false, error: "Pattern not found" });
	});

	it("treats a patterns file without its list as empty", async () => {
		seed("patterns.json", {});
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PATTERNS)).resolves.toEqual({
			success: true,
			data: [],
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_PATTERN, "p1"),
		).resolves.toEqual({ success: false, error: "Pattern not found" });
		seed("patterns.json", "null");
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_PATTERNS)).resolves.toMatchObject({
			success: false,
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_PATTERN, "p1"),
		).resolves.toMatchObject({ success: false });
	});

	it("removes a handbook entry", async () => {
		seed("handbook.json", { entries: [{ entry_id: "e1" }, { entry_id: "e2" }] });
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_HANDBOOK)).resolves.toEqual({
			success: true,
			data: [{ entry_id: "e1" }, { entry_id: "e2" }],
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_HANDBOOK_ENTRY, "e2"),
		).resolves.toEqual({ success: true });
		expect(stored("handbook.json").entries).toEqual([{ entry_id: "e1" }]);
		seed("handbook.json", {});
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_HANDBOOK)).resolves.toEqual({
			success: true,
			data: [],
		});
		await call(IPC_CHANNELS.CONTEXT_MESH_DELETE_HANDBOOK_ENTRY, "e1");
		expect(stored("handbook.json").entries).toEqual([]);
		seed("handbook.json", "null");
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_HANDBOOK)).resolves.toMatchObject({
			success: false,
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_DELETE_HANDBOOK_ENTRY, "e1"),
		).resolves.toMatchObject({ success: false });
	});
});

describe("skill transfers and recommendations", () => {
	it("updates the status of a known transfer only", async () => {
		seed("skill_transfers.json", { transfers: [{ transfer_id: "t1", status: "pending" }] });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_SKILL_TRANSFERS),
		).resolves.toEqual({ success: true, data: [{ transfer_id: "t1", status: "pending" }] });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_TRANSFER_STATUS, "t1", "applied"),
		).resolves.toEqual({ success: true });
		expect(stored("skill_transfers.json").transfers[0].status).toBe("applied");
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_TRANSFER_STATUS, "t9", "applied"),
		).resolves.toEqual({ success: false, error: "Transfer not found" });
		seed("skill_transfers.json", {});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_SKILL_TRANSFERS),
		).resolves.toEqual({ success: true, data: [] });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_TRANSFER_STATUS, "t1", "applied"),
		).resolves.toEqual({ success: false, error: "Transfer not found" });
		seed("skill_transfers.json", "null");
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_SKILL_TRANSFERS),
		).resolves.toMatchObject({ success: false });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_TRANSFER_STATUS, "t1", "x"),
		).resolves.toMatchObject({ success: false });
	});

	it("filters recommendations by target project and updates one", async () => {
		seed("recommendations.json", {
			recommendations: [
				{ recommendation_id: "r1", target_project: "/a", status: "active" },
				{ recommendation_id: "r2", target_project: "/b", status: "active" },
			],
		});
		const all = (await call(IPC_CHANNELS.CONTEXT_MESH_GET_RECOMMENDATIONS)) as {
			data: unknown[];
		};
		expect(all.data).toHaveLength(2);
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_RECOMMENDATIONS, "/b"),
		).resolves.toEqual({
			success: true,
			data: [{ recommendation_id: "r2", target_project: "/b", status: "active" }],
		});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_RECOMMENDATION_STATUS, "r1", "dismissed"),
		).resolves.toEqual({ success: true });
		expect(stored("recommendations.json").recommendations[0].status).toBe("dismissed");
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_RECOMMENDATION_STATUS, "r9", "dismissed"),
		).resolves.toEqual({ success: false, error: "Recommendation not found" });
		seed("recommendations.json", {});
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_RECOMMENDATIONS),
		).resolves.toEqual({ success: true, data: [] });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_RECOMMENDATION_STATUS, "r1", "x"),
		).resolves.toEqual({ success: false, error: "Recommendation not found" });
		seed("recommendations.json", "null");
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_GET_RECOMMENDATIONS),
		).resolves.toMatchObject({ success: false });
		await expect(
			call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_RECOMMENDATION_STATUS, "r1", "x"),
		).resolves.toMatchObject({ success: false });
	});

	it("says so when an edit cannot be saved", async () => {
		seed("skill_transfers.json", { transfers: [{ transfer_id: "t1" }] });
		seed("recommendations.json", { recommendations: [{ recommendation_id: "r1" }] });
		seed("patterns.json", { patterns: [{ pattern_id: "p1" }] });
		seed("handbook.json", { entries: [{ entry_id: "e1" }] });
		fsFaults.failMeshWrites = true;
		try {
			const failed = { success: false, error: "Could not save the context mesh" };
			await expect(
				call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_TRANSFER_STATUS, "t1", "applied"),
			).resolves.toEqual(failed);
			await expect(
				call(IPC_CHANNELS.CONTEXT_MESH_UPDATE_RECOMMENDATION_STATUS, "r1", "x"),
			).resolves.toEqual(failed);
			await expect(
				call(IPC_CHANNELS.CONTEXT_MESH_DELETE_PATTERN, "p1"),
			).resolves.toEqual(failed);
			await expect(
				call(IPC_CHANNELS.CONTEXT_MESH_DELETE_HANDBOOK_ENTRY, "e1"),
			).resolves.toEqual(failed);
		} finally {
			fsFaults.failMeshWrites = false;
		}
		expect(stored("patterns.json").patterns).toEqual([{ pattern_id: "p1" }]);
	});
});

describe("summary", () => {
	it("counts each file and lists the projects", async () => {
		seed("projects.json", {
			projects: [{ project_name: "app", project_path: "/a", extra: 1 }],
		});
		seed("patterns.json", { patterns: [{}, {}] });
		seed("handbook.json", { entries: [{}] });
		seed("skill_transfers.json", {
			transfers: [{ status: "pending" }, { status: "applied" }],
		});
		seed("recommendations.json", {
			recommendations: [{ status: "active" }, { status: "dismissed" }, { status: "active" }],
		});
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_SUMMARY)).resolves.toEqual({
			success: true,
			data: {
				project_count: 1,
				pattern_count: 2,
				handbook_entry_count: 1,
				skill_transfer_count: 2,
				recommendation_count: 3,
				active_recommendations: 2,
				pending_transfers: 1,
				projects: [{ name: "app", path: "/a" }],
			},
		});
	});

	it("reads files without their lists as empty, and a broken one as an error", async () => {
		for (const file of [
			"projects.json",
			"patterns.json",
			"handbook.json",
			"skill_transfers.json",
			"recommendations.json",
		]) {
			seed(file, {});
		}
		const summary = (await call(IPC_CHANNELS.CONTEXT_MESH_GET_SUMMARY)) as {
			data: Record<string, unknown>;
		};
		expect(summary.data).toMatchObject({ project_count: 0, recommendation_count: 0 });
		seed("handbook.json", "null");
		await expect(call(IPC_CHANNELS.CONTEXT_MESH_GET_SUMMARY)).resolves.toMatchObject({
			success: false,
		});
	});
});

describe("analysis", () => {
	it("starts and stops the service with the page's model", async () => {
		listeners.get(IPC_CHANNELS.CONTEXT_MESH_RUN_ANALYSIS)?.({}, "sonnet", "high");
		expect(meshService().execute).toHaveBeenCalledWith({
			command: "analyze",
			model: "sonnet",
			thinkingLevel: "high",
		});
		expect(call(IPC_CHANNELS.CONTEXT_MESH_STOP_ANALYSIS)).toEqual({
			success: true,
			cancelled: true,
		});
	});

	it("forwards service events to the window until cleanup", () => {
		const svc = meshService();
		svc.emit("status", "running");
		svc.emit("stream-chunk", "chunk");
		svc.emit("error", "boom");
		svc.emit("complete", { ok: 1 });
		expect(send.mock.calls).toEqual([
			[IPC_CHANNELS.CONTEXT_MESH_STATUS, "running"],
			[IPC_CHANNELS.CONTEXT_MESH_STREAM_CHUNK, "chunk"],
			[IPC_CHANNELS.CONTEXT_MESH_ERROR, "boom"],
			[IPC_CHANNELS.CONTEXT_MESH_COMPLETE, { ok: 1 }],
		]);
		cleanup();
		cleanup = () => undefined;
		send.mockClear();
		svc.emit("status", "late");
		expect(send).not.toHaveBeenCalled();
	});
});
