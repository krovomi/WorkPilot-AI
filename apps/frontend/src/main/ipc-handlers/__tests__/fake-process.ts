/**
 * A child process stand-in for handler tests: what it prints, then how it
 * ends, played on the next tick so the handler has attached its listeners.
 */
import { EventEmitter } from "node:events";

export interface FakeRun {
	stdout?: string | string[];
	stderr?: string;
	code?: number | null;
	error?: Error;
	/** Leave the process running: the test ends it with `finish`. */
	hang?: boolean;
}

export type FakeProcess = EventEmitter & {
	stdout: EventEmitter;
	stderr: EventEmitter;
	stdin: { write: (chunk: string) => boolean; end: () => void; written: string[] };
	pid: number;
	exitCode: number | null;
	signalCode: string | null;
	killed: boolean;
	kill: (signal?: string) => boolean;
	signals: string[];
	finish: (code: number | null) => void;
};

let nextPid = 4000;

export function fakeProcess(run: FakeRun = {}): FakeProcess {
	const proc = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
		pid: nextPid++,
		exitCode: null as number | null,
		signalCode: null as string | null,
		killed: false,
		signals: [] as string[],
	}) as FakeProcess;
	const written: string[] = [];
	proc.stdin = {
		write: (chunk: string) => {
			written.push(chunk);
			return true;
		},
		end: () => undefined,
		written,
	};
	proc.kill = (signal = "SIGTERM") => {
		proc.signals.push(signal);
		proc.killed = true;
		return true;
	};
	proc.finish = (code) => {
		proc.exitCode = code;
		proc.emit("close", code);
		proc.emit("exit", code);
	};
	setTimeout(() => {
		if (run.error) {
			proc.emit("error", run.error);
			return;
		}
		const chunks = Array.isArray(run.stdout) ? run.stdout : run.stdout ? [run.stdout] : [];
		for (const chunk of chunks) proc.stdout.emit("data", Buffer.from(chunk));
		if (run.stderr) proc.stderr.emit("data", Buffer.from(run.stderr));
		if (!run.hang) proc.finish(run.code ?? 0);
	}, 0);
	return proc;
}

/** A window whose sends are recorded, alive until `destroyed` is set. */
export function fakeWindow() {
	const sent: unknown[][] = [];
	const win = {
		destroyed: false,
		isDestroyed: () => win.destroyed,
		webContents: {
			isDestroyed: () => win.destroyed,
			send: (...args: unknown[]) => {
				sent.push(args);
			},
		},
		sent,
	};
	return win;
}
