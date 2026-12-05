/**
 * A task's implementation plan followed on disk: read once at the start, then
 * on every finished write, a half-written file skipped, a missing plan told,
 * and a task followed again replacing its earlier watch.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileWatcher, fileWatcher } from "../file-watcher";

let spec: string;
let watcher: FileWatcher;
const plan = (status: string) => JSON.stringify({ feature: "Login", status, phases: [] });

beforeEach(() => {
	spec = mkdtempSync(path.join(tmpdir(), "plan-watch-"));
	watcher = new FileWatcher();
});

afterEach(async () => {
	await watcher.unwatch("t1");
	rmSync(spec, { recursive: true, force: true });
});

describe("a task's plan", () => {
	it("is sent at the start, then after each finished write", async () => {
		const file = path.join(spec, "implementation_plan.json");
		writeFileSync(file, plan("planning"));
		const progress: unknown[] = [];
		watcher.on("progress", (taskId, p) => progress.push([taskId, p.status]));
		await watcher.watch("t1", spec);
		expect(progress).toEqual([["t1", "planning"]]);
		expect(watcher.getCurrentPlan("t1")).toMatchObject({ status: "planning" });

		// Give the watcher time to be ready before writing.
		await new Promise((resolve) => setTimeout(resolve, 200));
		writeFileSync(file, plan("in_progress"));
		await vi.waitFor(() => expect(progress).toContainEqual(["t1", "in_progress"]), { timeout: 5000, interval: 50 });

		writeFileSync(file, "{ half written");
		expect(watcher.getCurrentPlan("t1")).toBeNull();
	});

	it("is not followed when missing, and a broken one is skipped at the start", async () => {
		const errors: unknown[] = [];
		watcher.on("error", (...args) => errors.push(args));
		await watcher.watch("t1", spec);
		expect(errors).toEqual([["t1", `Plan file not found: ${path.join(spec, "implementation_plan.json")}`]]);
		expect(watcher.getCurrentPlan("t1")).toBeNull();

		writeFileSync(path.join(spec, "implementation_plan.json"), "not json");
		const progress = vi.fn();
		watcher.on("progress", progress);
		await watcher.watch("t1", spec);
		expect(progress).not.toHaveBeenCalled();
	});

	it("followed again replaces the earlier watch, and stops when unwatched", async () => {
		writeFileSync(path.join(spec, "implementation_plan.json"), plan("planning"));
		const progress = vi.fn();
		watcher.on("progress", progress);
		await watcher.watch("t1", spec);
		await watcher.watch("t1", spec);
		expect(progress).toHaveBeenCalledTimes(2);
		await watcher.unwatch("t1");
		await watcher.unwatch("t1");
		expect(watcher.getCurrentPlan("t1")).toBeNull();
	});
});

it("a watcher failure is told for its task", async () => {
	writeFileSync(path.join(spec, "implementation_plan.json"), plan("planning"));
	await watcher.watch("t1", spec);
	const errors: unknown[] = [];
	watcher.on("error", (...args) => errors.push(args));
	const inner = (watcher as unknown as { watchers: Map<string, { watcher: { emit(e: string, v: unknown): void } }> }).watchers;
	inner.get("t1")?.watcher.emit("error", new Error("EMFILE: too many open files"));
	inner.get("t1")?.watcher.emit("error", "ENOSPC");
	expect(errors).toEqual([
		["t1", "EMFILE: too many open files"],
		["t1", "ENOSPC"],
	]);
	expect(fileWatcher).toBeInstanceOf(FileWatcher);
});
