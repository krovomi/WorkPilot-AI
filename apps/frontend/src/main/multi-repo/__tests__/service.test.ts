// @vitest-environment node
/**
 * The app holds at most one multi-repo run per orchestration folder: a second
 * start is refused while the first runs, a stop reaches the running one, and
 * a finished run frees its folder.
 */
import { describe, expect, it, vi } from "vitest";

const runs = vi.hoisted(() => [] as Array<{ dir: string; running: boolean; stopped: boolean; finish: () => void }>);

vi.mock("../run", () => ({
	MultiRepoRun: class {
		running = true;
		stopped = false;
		finish: () => void = () => undefined;
		constructor(public dir: string) {
			runs.push(this);
		}
		run(): Promise<void> {
			return new Promise((resolve) => {
				this.finish = () => {
					this.running = false;
					resolve();
				};
			});
		}
		stop(): void {
			this.stopped = true;
		}
	},
}));

import { isMultiRepoRunning, startMultiRepoRun, stopMultiRepoRun } from "../service";

const host = {} as never;

describe("multi-repo runs", () => {
	it("runs one orchestration at a time per folder, and frees the folder when it ends", async () => {
		expect(isMultiRepoRunning("/o/a")).toBe(false);
		expect(stopMultiRepoRun("/o/a")).toBe(false);

		expect(startMultiRepoRun("/o/a", host)).toBe(true);
		expect(isMultiRepoRunning("/o/a")).toBe(true);
		expect(startMultiRepoRun("/o/a", host)).toBe(false);
		expect(runs).toHaveLength(1);

		expect(stopMultiRepoRun("/o/a")).toBe(true);
		expect(runs[0].stopped).toBe(true);

		runs[0].finish();
		await vi.waitFor(() => expect(isMultiRepoRunning("/o/a")).toBe(false));
		expect(stopMultiRepoRun("/o/a")).toBe(false);
	});

	it("keeps a newer run of the folder when an older one ends after it", async () => {
		expect(startMultiRepoRun("/o/b", host)).toBe(true);
		const older = runs.at(-1);
		if (!older) throw new Error("no run");
		// The older run reports it is no longer running before its promise settles.
		older.running = false;
		expect(startMultiRepoRun("/o/b", host)).toBe(true);
		const newer = runs.at(-1);

		older.finish();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(isMultiRepoRunning("/o/b")).toBe(true);
		expect(stopMultiRepoRun("/o/b")).toBe(true);
		expect(newer?.stopped).toBe(true);
	});
});
