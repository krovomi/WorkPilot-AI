import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	TaskLogEntry,
	TaskLogPhase,
	TaskLogStreamChunk,
	TaskLogs,
	TaskPhaseLog,
} from "../../shared/types";
import { TaskLogService, taskLogService } from "../task-log-service";
import { TASK_WORKTREE_DIR } from "../worktree-paths";

const SPECS = ".workpilot/specs";
const SPEC_ID = "001-feature";

function entry(
	phase: TaskLogPhase,
	content: string,
	extra: Partial<TaskLogEntry> = {},
): TaskLogEntry {
	return {
		timestamp: "2026-11-29T10:00:00Z",
		type: "text",
		content,
		phase,
		...extra,
	};
}

function phaseLog(
	phase: TaskLogPhase,
	status: TaskPhaseLog["status"],
	entries: TaskLogEntry[] = [],
	times: Partial<Pick<TaskPhaseLog, "started_at" | "completed_at">> = {},
): TaskPhaseLog {
	return {
		phase,
		status,
		started_at: times.started_at ?? null,
		completed_at: times.completed_at ?? null,
		entries,
	};
}

function logs(
	phases: Partial<TaskLogs["phases"]> = {},
	updated = "2026-11-29T10:00:00Z",
): TaskLogs {
	return {
		spec_id: SPEC_ID,
		created_at: "2026-11-29T09:00:00Z",
		updated_at: updated,
		phases: {
			planning: phases.planning ?? phaseLog("planning", "pending"),
			coding: phases.coding ?? phaseLog("coding", "pending"),
			validation: phases.validation ?? phaseLog("validation", "pending"),
		},
	};
}

function writeLogs(dir: string, value: TaskLogs | string, name = "task_logs.json") {
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		path.join(dir, name),
		typeof value === "string" ? value : JSON.stringify(value),
		"utf-8",
	);
}

describe("TaskLogService", () => {
	let project: string;
	let specDir: string;
	let worktreeSpecDir: string;
	let service: TaskLogService;

	beforeEach(() => {
		project = mkdtempSync(path.join(tmpdir(), "wp-task-logs-"));
		specDir = path.join(project, SPECS, SPEC_ID);
		worktreeSpecDir = path.join(project, TASK_WORKTREE_DIR, SPEC_ID, SPECS, SPEC_ID);
		service = new TaskLogService();
	});

	afterEach(() => {
		service.stopWatching(SPEC_ID);
		vi.useRealTimers();
		rmSync(project, { recursive: true, force: true });
	});

	describe("loadLogsFromPath", () => {
		it("returns null when the folder has no task_logs.json", () => {
			expect(service.loadLogsFromPath(specDir)).toBeNull();
		});

		it("reads the file and keeps it as the cached copy", () => {
			const value = logs({ planning: phaseLog("planning", "active", [entry("planning", "a")]) });
			writeLogs(specDir, value);
			expect(service.loadLogsFromPath(specDir)).toEqual(value);
		});

		it("serves the last good copy while the backend is mid-write", () => {
			const value = logs();
			writeLogs(specDir, value);
			service.loadLogsFromPath(specDir);
			writeLogs(specDir, '{"spec_id": "001-fea');
			expect(service.loadLogsFromPath(specDir)).toEqual(value);
		});

		it("returns null for a broken file it never read before", () => {
			writeLogs(specDir, "not json");
			expect(service.loadLogsFromPath(specDir)).toBeNull();
		});

		it("does not count phases that have no entries list", () => {
			const odd = logs();
			// A file written by an older backend can lack a phase altogether.
			delete (odd.phases as Partial<TaskLogs["phases"]>).validation;
			writeLogs(specDir, odd);
			expect(service.loadLogsFromPath(specDir)?.phases.validation).toBeUndefined();
		});
	});

	describe("loadLogs with a worktree", () => {
		it("uses the main logs alone when the task has no worktree", () => {
			const value = logs();
			writeLogs(specDir, value);
			expect(service.loadLogs(specDir, project, SPECS, SPEC_ID)).toEqual(value);
			expect(service.loadLogs(specDir)).toEqual(value);
		});

		it("returns null when neither copy exists", () => {
			expect(service.loadLogs(specDir)).toBeNull();
		});

		it("uses the main logs when the worktree has no log file yet", () => {
			const value = logs();
			writeLogs(specDir, value);
			mkdirSync(worktreeSpecDir, { recursive: true });
			expect(service.loadLogs(specDir, project, SPECS, SPEC_ID)).toEqual(value);
		});

		it("returns null when the worktree exists but no copy has logs", () => {
			mkdirSync(worktreeSpecDir, { recursive: true });
			expect(service.loadLogs(specDir, project, SPECS, SPEC_ID)).toBeNull();
		});

		it("uses the worktree logs when the main folder has none", () => {
			const value = logs({ coding: phaseLog("coding", "active", [entry("coding", "w")]) });
			writeLogs(worktreeSpecDir, value);
			expect(service.loadLogs(specDir, project, SPECS, SPEC_ID)).toEqual(value);
		});

		it("merges planning from main and coding/validation from the worktree", () => {
			const mainPlanning = phaseLog("planning", "completed", [
				entry("planning", "p1"),
				entry("planning", "p2"),
			]);
			writeLogs(
				specDir,
				logs({ planning: mainPlanning }, "2026-11-29T10:00:00Z"),
			);
			const wtCoding = phaseLog("coding", "active", [entry("coding", "c1")]);
			const wtValidation = phaseLog("validation", "active");
			writeLogs(
				worktreeSpecDir,
				logs(
					{
						planning: phaseLog("planning", "completed", [entry("planning", "p1")]),
						coding: wtCoding,
						validation: wtValidation,
					},
					"2026-11-29T11:00:00Z",
				),
			);

			const merged = service.loadLogs(specDir, project, SPECS, SPEC_ID);
			expect(merged?.phases.planning).toEqual(mainPlanning);
			expect(merged?.phases.coding).toEqual(wtCoding);
			// An active phase with no entries still comes from the worktree.
			expect(merged?.phases.validation).toEqual(wtValidation);
			expect(merged?.updated_at).toBe("2026-11-29T11:00:00.000Z");
		});

		it("keeps main's coding while the worktree's is still pending, and takes the longer planning", () => {
			const mainCoding = phaseLog("coding", "completed", [entry("coding", "m")]);
			writeLogs(specDir, logs({ coding: mainCoding }, "2026-11-29T12:00:00Z"));
			const wtPlanning = phaseLog("planning", "completed", [entry("planning", "w")]);
			writeLogs(
				worktreeSpecDir,
				logs({ planning: wtPlanning }, "2026-11-29T11:00:00Z"),
			);

			const merged = service.loadLogs(specDir, project, SPECS, SPEC_ID);
			expect(merged?.phases.planning).toEqual(wtPlanning);
			expect(merged?.phases.coding).toEqual(mainCoding);
			expect(merged?.phases.validation.status).toBe("pending");
			expect(merged?.updated_at).toBe("2026-11-29T12:00:00.000Z");
		});

		it("falls back to the other copy's phase when the chosen one lacks it", () => {
			const main = logs({ coding: phaseLog("coding", "completed", [entry("coding", "m")]) });
			delete (main.phases as Partial<TaskLogs["phases"]>).planning;
			writeLogs(specDir, main);
			const wt = logs();
			delete (wt.phases as Partial<TaskLogs["phases"]>).coding;
			delete (wt.phases as Partial<TaskLogs["phases"]>).validation;
			writeLogs(worktreeSpecDir, wt);

			const merged = service.loadLogs(specDir, project, SPECS, SPEC_ID);
			// Neither side counts entries for planning: main has none, so the worktree's wins.
			expect(merged?.phases.planning).toEqual(wt.phases.planning);
			// The worktree has no coding phase (status undefined, not "pending") → undefined, then main's.
			expect(merged?.phases.coding).toEqual(main.phases.coding);
			expect(merged?.phases.validation).toEqual(main.phases.validation);
		});
	});

	describe("getPerLlmLogs", () => {
		it("returns one log per model, the copy with the most entries winning", () => {
			const claudeSmall = logs({
				planning: phaseLog("planning", "completed", [
					entry("planning", "a", { provider: "claude", model: "opus" }),
				]),
			});
			const claudeBig = logs({
				planning: phaseLog("planning", "completed", [
					entry("planning", "a", { provider: "claude", model: "opus" }),
					entry("planning", "b"),
				]),
			});
			const ollama = logs({
				coding: phaseLog("coding", "active", [
					entry("coding", "x"),
					entry("coding", "y", { model: "llama3" }),
				]),
			});
			writeLogs(specDir, claudeBig, "task_logs.claude-opus.json");
			writeLogs(specDir, ollama, "task_logs.ollama-llama3.json");
			// The shared feed and unrelated files are ignored.
			writeLogs(specDir, claudeBig, "task_logs.json");
			writeLogs(specDir, "{}", "notes.json");
			// Unattributed and broken files are skipped.
			writeLogs(specDir, logs(), "task_logs.legacy.json");
			writeLogs(specDir, "{broken", "task_logs.mid-write.json");
			writeLogs(worktreeSpecDir, claudeSmall, "task_logs.claude-opus.json");

			const found = service.getPerLlmLogs(specDir, project, SPECS, SPEC_ID);
			expect(found).toHaveLength(2);
			const claude = found.find((l) => l.provider === "claude");
			expect(claude?.model).toBe("opus");
			expect(claude?.logs).toEqual(claudeBig);
			const llama = found.find((l) => l.model === "llama3");
			expect(llama?.provider).toBe("");
		});

		it("lets a bigger worktree copy replace the main one and names a provider without model", () => {
			const small = logs({
				coding: phaseLog("coding", "active", [entry("coding", "a", { provider: "copilot" })]),
			});
			const big = logs({
				coding: phaseLog("coding", "active", [
					entry("coding", "a", { provider: "copilot" }),
					entry("coding", "b"),
				]),
			});
			writeLogs(specDir, small, "task_logs.copilot.json");
			writeLogs(worktreeSpecDir, big, "task_logs.copilot.json");
			const found = service.getPerLlmLogs(specDir, project, SPECS, SPEC_ID);
			expect(found).toEqual([{ provider: "copilot", model: "", logs: big }]);
		});

		it("returns nothing when the spec folder is missing or is a file", () => {
			expect(service.getPerLlmLogs(specDir)).toEqual([]);
			mkdirSync(path.dirname(specDir), { recursive: true });
			writeFileSync(specDir, "a file, not a folder", "utf-8");
			expect(service.getPerLlmLogs(specDir)).toEqual([]);
		});

		it("reads the worktree registered by startWatching", () => {
			vi.useFakeTimers();
			const tagged = logs({
				planning: phaseLog("planning", "active", [
					entry("planning", "a", { provider: "claude", model: "sonnet" }),
				]),
			});
			writeLogs(worktreeSpecDir, tagged, "task_logs.claude-sonnet.json");
			service.startWatching(SPEC_ID, specDir, project, SPECS);
			expect(service.getPerLlmLogs(specDir)).toHaveLength(1);
		});
	});

	describe("watching", () => {
		function collect() {
			const changed: TaskLogs[] = [];
			const chunks: TaskLogStreamChunk[] = [];
			service.on("logs-changed", (id: string, value: TaskLogs) => {
				expect(id).toBe(SPEC_ID);
				changed.push(value);
			});
			service.on("stream-chunk", (id: string, chunk: TaskLogStreamChunk) => {
				expect(id).toBe(SPEC_ID);
				chunks.push(chunk);
			});
			return { changed, chunks };
		}

		beforeEach(() => {
			vi.useFakeTimers();
		});

		it("emits the new logs, phase boundaries and new entries when the main file changes", () => {
			writeLogs(specDir, logs());
			const { changed, chunks } = collect();
			service.startWatching(SPEC_ID, specDir);

			vi.advanceTimersByTime(1000);
			expect(changed).toHaveLength(0);

			const next = logs({
				planning: phaseLog(
					"planning",
					"completed",
					[
						entry("planning", "plan", { subtask_id: "s1" }),
						entry("planning", "", {
							type: "tool_start",
							tool_name: "Read",
							tool_input: "a.ts",
						}),
					],
					{ completed_at: "2026-11-29T10:05:00Z" },
				),
				coding: phaseLog("coding", "active", [], {
					started_at: "2026-11-29T10:06:00Z",
				}),
				validation: phaseLog("validation", "failed"),
			});
			writeLogs(specDir, next);
			vi.advanceTimersByTime(1000);

			expect(changed).toEqual([next]);
			expect(chunks).toEqual([
				{ type: "phase_end", phase: "planning", timestamp: "2026-11-29T10:05:00Z" },
				{
					type: "text",
					content: "plan",
					phase: "planning",
					timestamp: "2026-11-29T10:00:00Z",
					subtask_id: "s1",
				},
				{
					type: "tool_start",
					content: "",
					phase: "planning",
					timestamp: "2026-11-29T10:00:00Z",
					subtask_id: undefined,
					tool: { name: "Read", input: "a.ts" },
				},
				{ type: "phase_start", phase: "coding", timestamp: "2026-11-29T10:06:00Z" },
				expect.objectContaining({ type: "phase_end", phase: "validation" }),
			]);

			// Same content on the next tick: nothing new.
			vi.advanceTimersByTime(1000);
			expect(changed).toHaveLength(1);
		});

		it("stamps phase boundaries with the current time when the backend gave none", () => {
			const { chunks } = collect();
			service.startWatching(SPEC_ID, specDir);
			writeLogs(
				specDir,
				logs({ planning: phaseLog("planning", "active") }),
			);
			vi.advanceTimersByTime(1000);
			expect(chunks).toEqual([
				expect.objectContaining({ type: "phase_start", phase: "planning" }),
			]);
			expect(chunks[0].timestamp).toEqual(expect.any(String));
		});

		it("does not emit when the changed file cannot be parsed and no copy was cached", () => {
			const { changed } = collect();
			service.startWatching(SPEC_ID, specDir);
			writeLogs(specDir, "{ half");
			vi.advanceTimersByTime(1000);
			expect(changed).toHaveLength(0);
		});

		it("skips a missing phase and phases whose entry count did not grow", () => {
			const first = logs({
				coding: phaseLog("coding", "active", [entry("coding", "a")]),
			});
			writeLogs(specDir, first);
			const { chunks } = collect();
			service.startWatching(SPEC_ID, specDir);
			const second = logs({
				coding: phaseLog("coding", "active", [entry("coding", "a")]),
			});
			delete (second.phases as Partial<TaskLogs["phases"]>).validation;
			second.updated_at = "2026-11-29T10:30:00Z";
			writeLogs(specDir, second);
			vi.advanceTimersByTime(1000);
			expect(chunks).toEqual([]);
		});

		it("discovers a worktree created after the watch started and follows its file", () => {
			writeLogs(specDir, logs());
			const { changed, chunks } = collect();
			service.startWatching(SPEC_ID, specDir, project, SPECS);

			const wt = logs({
				coding: phaseLog("coding", "active", [entry("coding", "from worktree")]),
			});
			writeLogs(worktreeSpecDir, wt);
			vi.advanceTimersByTime(1000);

			expect(changed).toHaveLength(1);
			expect(changed[0].phases.coding.entries[0].content).toBe("from worktree");
			expect(chunks.map((c) => c.content ?? c.type)).toContain("from worktree");
		});

		it("reads both files at start when the worktree already exists", () => {
			writeLogs(specDir, logs());
			writeLogs(worktreeSpecDir, logs({ coding: phaseLog("coding", "active") }));
			const { changed } = collect();
			service.startWatching(SPEC_ID, specDir, project, SPECS);
			vi.advanceTimersByTime(1000);
			// Unchanged since the start: nothing emitted.
			expect(changed).toHaveLength(0);
		});

		it("survives log files that turn into unreadable entries", () => {
			// A folder named task_logs.json exists but cannot be read as a file.
			mkdirSync(path.join(specDir, "task_logs.json"), { recursive: true });
			mkdirSync(path.join(worktreeSpecDir, "task_logs.json"), { recursive: true });
			const { changed } = collect();
			service.startWatching(SPEC_ID, specDir, project, SPECS);
			vi.advanceTimersByTime(1000);
			expect(changed).toHaveLength(0);
		});

		it("ignores a second start for the same folder and restarts for another one", () => {
			writeLogs(specDir, logs());
			const { changed } = collect();
			service.startWatching(SPEC_ID, specDir);
			service.startWatching(SPEC_ID, specDir);

			const other = path.join(project, "other");
			writeLogs(other, logs());
			service.startWatching(SPEC_ID, other);
			writeLogs(specDir, logs({ planning: phaseLog("planning", "active") }));
			vi.advanceTimersByTime(1000);
			// The first folder is no longer watched.
			expect(changed).toHaveLength(0);

			writeLogs(other, logs({ planning: phaseLog("planning", "active") }));
			vi.advanceTimersByTime(1000);
			expect(changed).toHaveLength(1);
		});

		it("stops polling after stopWatching", () => {
			const { changed } = collect();
			service.startWatching(SPEC_ID, specDir);
			service.stopWatching(SPEC_ID);
			service.stopWatching(SPEC_ID);
			writeLogs(specDir, logs({ planning: phaseLog("planning", "active") }));
			vi.advanceTimersByTime(3000);
			expect(changed).toHaveLength(0);
		});
	});

	it("forgets a cached copy on clearCache", () => {
		writeLogs(specDir, logs());
		service.loadLogsFromPath(specDir);
		service.clearCache(specDir);
		writeLogs(specDir, "{ broken");
		expect(service.loadLogsFromPath(specDir)).toBeNull();
	});

	it("exports a shared instance", () => {
		expect(taskLogService).toBeInstanceOf(TaskLogService);
	});
});
