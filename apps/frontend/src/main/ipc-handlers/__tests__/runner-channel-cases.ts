/**
 * The cases every "run a Python runner, stream its lines" channel shares:
 * `<PREFIX>_EVENT:` lines reach every window, the `<PREFIX>_RESULT:` line is
 * the answer (even split across reads or without a final newline), the
 * `<PREFIX>_ERROR:` line, an unreadable result, the exit code or a failure
 * to start refuse the run, and a new run or a cancel stops the one in
 * progress while the old one ending leaves the new one cancellable.
 *
 * The test file mocks electron, the spawn and the Python helpers itself,
 * then calls `runnerChannelCases` inside its `describe`.
 */
import { expect, it, vi } from "vitest";
import type { FakeProcess, FakeRun } from "./fake-process";

export interface RunnerChannel {
	/** The runner's name in its messages: "doc drift runner". */
	label: string;
	/** The line prefix without its suffix: "DOC_DRIFT". */
	prefix: string;
	channels: { event: string; result: string; error: string };
	/** Starts a run on a valid request. */
	run: () => Promise<unknown>;
	/** The cancel channel, called synchronously. */
	cancel: () => unknown;
	next: (run: FakeRun) => void;
	procs: FakeProcess[];
	sent: unknown[][];
}

export function runnerChannelCases(c: RunnerChannel): void {
	it("answers the result line, even split across reads and without a final newline, and sends the events", async () => {
		c.next({
			stdout: [
				`${c.prefix}_EVENT:{"step":1}\n${c.prefix}_EVENT:{bad\n\nnoise\n${c.prefix}_RESULT:{"fou`,
				'nd":2}',
			],
			stderr: "warning",
		});
		await expect(c.run()).resolves.toEqual({ found: 2 });
		expect(c.sent).toEqual([
			[c.channels.event, { step: 1 }],
			[c.channels.result, { found: 2 }],
		]);
	});

	it("refuses with the runner's error line, an unreadable result, its exit code or a failure to start", async () => {
		c.next({ stdout: `${c.prefix}_ERROR:"Nothing\\nto do"\n`, code: 1 });
		await expect(c.run()).rejects.toThrow(/^Nothing\nto do$/);
		c.next({ stdout: `${c.prefix}_RESULT:{oops\n` });
		await expect(c.run()).rejects.toThrow(`${c.label} exited with code 0`);
		c.next({ stdout: `${c.prefix}_RESULT:{"found":0}\n`, code: 2 });
		await expect(c.run()).rejects.toThrow(`${c.label} exited with code 2`);
		c.next({ error: new Error("ENOENT") });
		await expect(c.run()).rejects.toThrow(`Failed to start ${c.label}: ENOENT`);
		expect(c.sent.map(([channel]) => channel)).toEqual(Array(4).fill(c.channels.error));
	});

	it("stops the run in progress when a new one starts or on cancel, the old one ending forgetting nothing", async () => {
		c.next({ hang: true });
		const first = c.run();
		await vi.waitFor(() => expect(c.procs).toHaveLength(1));
		c.next({ hang: true });
		const second = c.run();
		await vi.waitFor(() => expect(c.procs).toHaveLength(2));
		expect(c.procs[0].signals).toEqual(["SIGTERM"]);
		c.procs[0].finish(null);
		await expect(first).rejects.toThrow("exited with code null");
		c.procs[0].emit("error", new Error("late"));
		// The second run is still the one in progress: cancel stops it.
		expect(c.cancel()).toBe(true);
		expect(c.procs[1].signals).toEqual(["SIGTERM"]);
		c.procs[1].finish(null);
		await expect(second).rejects.toThrow();
		c.cancel();
		expect(c.procs[1].signals).toEqual(["SIGTERM"]);
	});
}
