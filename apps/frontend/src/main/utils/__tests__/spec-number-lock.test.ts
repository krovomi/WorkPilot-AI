// @vitest-environment node
/**
 * The spec numbering lock on a real project folder: one holder at a time,
 * a lock left by a dead process taken over, a live one waited for, and the
 * next number read from the project's specs and every task worktree's.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The next exclusive create of the lock fails with this code, as if raced or refused. */
const race = vi.hoisted(() => ({ code: null as string | null }));

vi.mock("node:fs", async () => {
	const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
	return {
		...actual,
		writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
			const options = args[2];
			if (race.code && typeof options === "object" && options?.flag === "wx") {
				const error = Object.assign(new Error(race.code), { code: race.code });
				race.code = null;
				throw error;
			}
			return actual.writeFileSync(...args);
		},
	};
});

import { SpecNumberLock, SpecNumberLockError, withSpecNumberLock } from "../spec-number-lock";

let project: string;
let lockFile: string;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "spec-lock-"));
	lockFile = path.join(project, ".workpilot", ".locks", "spec-numbering.lock");
	race.code = null;
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(project, { recursive: true, force: true });
});

function specs(base: string, names: string[]): void {
	for (const name of names) mkdirSync(path.join(base, name), { recursive: true });
}

describe("SpecNumberLock", () => {
	it("holds the lock with its pid, and numbers after the highest spec of the project and its worktrees", async () => {
		specs(path.join(project, ".workpilot", "specs"), ["001-first", "004-fourth", "notes", "12-short"]);
		writeFileSync(path.join(project, ".workpilot", "specs", "009-a-file"), "");
		const tasks = path.join(project, ".workpilot", "worktrees", "tasks");
		specs(path.join(tasks, "007-task", ".workpilot", "specs"), ["007-task"]);
		mkdirSync(path.join(tasks, "002-empty"), { recursive: true });
		writeFileSync(path.join(tasks, "README"), "");

		const lock = new SpecNumberLock(project);
		await lock.acquire();
		expect(readFileSync(lockFile, "utf-8")).toBe(String(process.pid));
		expect(lock.getNextSpecNumber()).toBe(8);
		specs(path.join(project, ".workpilot", "specs"), ["020-later"]);
		expect(lock.getNextSpecNumber()).toBe(8);

		lock.release();
		expect(existsSync(lockFile)).toBe(false);
		lock.release();
	});

	it("reads the specs under another base folder", async () => {
		specs(path.join(project, "auto", "specs"), ["030-x"]);
		await expect(withSpecNumberLock(project, (lock) => lock.getNextSpecNumber("auto"))).resolves.toBe(31);
		expect(existsSync(lockFile)).toBe(false);
	});

	it("starts at 1, and ignores spec and worktree folders it cannot list", async () => {
		mkdirSync(path.join(project, ".workpilot", "worktrees"), { recursive: true });
		writeFileSync(path.join(project, ".workpilot", "worktrees", "tasks"), "not a folder");
		writeFileSync(path.join(project, "specs"), "not a folder");
		await expect(withSpecNumberLock(project, (lock) => lock.getNextSpecNumber("."))).resolves.toBe(1);
	});

	it("refuses to number without the lock", () => {
		const lock = new SpecNumberLock(project);
		expect(() => lock.getNextSpecNumber()).toThrow(SpecNumberLockError);
		expect(() => lock.getNextSpecNumber()).toThrow("Lock must be acquired before getting next spec number");
		try {
			lock.getNextSpecNumber();
		} catch (error) {
			expect((error as Error).name).toBe("SpecNumberLockError");
		}
	});

	it("takes over a lock left by a process that is gone", async () => {
		mkdirSync(path.dirname(lockFile), { recursive: true });
		writeFileSync(lockFile, "2147483646");
		const lock = new SpecNumberLock(project);
		await lock.acquire();
		expect(readFileSync(lockFile, "utf-8")).toBe(String(process.pid));
		lock.release();
	});

	it("tries again when another process created the lock first, and stops on any other failure", async () => {
		race.code = "EEXIST";
		const lock = new SpecNumberLock(project);
		await lock.acquire();
		expect(readFileSync(lockFile, "utf-8")).toBe(String(process.pid));
		lock.release();

		race.code = "EACCES";
		await expect(new SpecNumberLock(project).acquire()).rejects.toThrow("EACCES");
	});

	it("waits for a live holder to let go", async () => {
		const holder = new SpecNumberLock(project);
		await holder.acquire();
		const waiter = new SpecNumberLock(project);
		let acquired = false;
		const waiting = waiter.acquire().then(() => {
			acquired = true;
		});
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(acquired).toBe(false);

		holder.release();
		await waiting;
		expect(acquired).toBe(true);
		waiter.release();
	});

	it("gives up after 30 seconds on a lock it cannot read or remove", async () => {
		mkdirSync(lockFile, { recursive: true });
		vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
		const lock = new SpecNumberLock(project);
		const outcome = expect(lock.acquire()).rejects.toThrow("Could not acquire spec numbering lock after 30s");
		await vi.advanceTimersByTimeAsync(30_100);
		await outcome;
	});

	it("gives up on a lock whose content is no pid", async () => {
		mkdirSync(path.dirname(lockFile), { recursive: true });
		writeFileSync(lockFile, "someone");
		vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
		const lock = new SpecNumberLock(project);
		const outcome = expect(lock.acquire()).rejects.toThrow(SpecNumberLockError);
		await vi.advanceTimersByTimeAsync(30_100);
		await outcome;
		expect(readFileSync(lockFile, "utf-8")).toBe("someone");
	});
});
