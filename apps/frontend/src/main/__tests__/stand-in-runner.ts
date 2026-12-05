/**
 * A stand-in for a backend Python runner, run by node.
 *
 * The services of the main process spawn `<python> <backend>/runners/<name>.py
 * …args` and read what it prints. Here `<python>` is node itself and the
 * runner file is a small JS program: it records the argv, cwd, a few env
 * variables and the files its arguments name into `seen.json`, then plays
 * `script.json` (stdout chunks, stderr, exit code, a pause). A real process,
 * so pipes, exit codes and kills behave as they do on every OS of the CI.
 */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface RunnerScript {
	/** Written to stdout in order, a few ms apart. */
	out?: string[];
	err?: string;
	code?: number;
	/** Wait this long before exiting (to test timeouts and cancels). */
	sleepMs?: number;
}

export interface Seen {
	argv: string[];
	cwd: string;
	env: Record<string, string | undefined>;
	/** The content of each argument that named a file, read when the runner started. */
	files: Record<string, string>;
}

const PROGRAM = `
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const script = fs.existsSync(path.join(dir, "script.json"))
  ? JSON.parse(fs.readFileSync(path.join(dir, "script.json"), "utf-8"))
  : {};
const env = {};
for (const k of ["STAND_IN_MARK", "PYTHONUTF8", "PYTHONIOENCODING", "PYTHONUNBUFFERED"]) env[k] = process.env[k];
const files = {};
for (const arg of process.argv.slice(2)) {
  try { if (fs.statSync(arg).isFile()) files[arg] = fs.readFileSync(arg, "utf-8"); } catch {}
}
fs.writeFileSync(path.join(dir, "seen.json"),
  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), env, files }));
let i = 0;
const next = () => {
  if (i < (script.out || []).length) { process.stdout.write(script.out[i++]); setTimeout(next, 5); return; }
  if (script.err) process.stderr.write(script.err);
  setTimeout(() => process.exit(script.code || 0), script.sleepMs || 0);
};
next();
`;

export interface StandInBackend {
	/** The backend folder (holds `runners/`). */
	dir: string;
	/** The interpreter to configure: node. */
	python: string;
	script(script: RunnerScript): void;
	seen(): Seen;
	ran(): boolean;
	cleanup(): void;
}

/** A temp backend whose `runners/` holds stand-ins for each runner name. */
export function standInBackend(...runnerNames: string[]): StandInBackend {
	// Resolved: a run reads its cwd resolved (/private/var/… for /var/… on macOS).
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-stand-in-")));
	const runners = path.join(dir, "runners");
	mkdirSync(runners);
	for (const name of runnerNames) {
		writeFileSync(path.join(runners, name), PROGRAM, "utf-8");
	}
	return {
		dir,
		python: process.execPath,
		script(script) {
			writeFileSync(path.join(runners, "script.json"), JSON.stringify(script), "utf-8");
		},
		seen() {
			return JSON.parse(readFileSync(path.join(runners, "seen.json"), "utf-8"));
		},
		ran() {
			return existsSync(path.join(runners, "seen.json"));
		},
		cleanup() {
			// Windows keeps the folder busy while a run that just finished or was killed exits,
			// and a background run (recordTaskOutcome) may still be exiting: up to 10 s on a busy runner.
			try {
				rmSync(dir, { recursive: true, force: true, maxRetries: 100, retryDelay: 100 });
			} catch (error) {
				// A fire-and-forget run the test cannot wait for may hold the folder longer on a
				// loaded Windows runner: the folder stays in the temp dir rather than fail the test.
				const code = (error as NodeJS.ErrnoException).code;
				if (code !== "EBUSY" && code !== "EPERM") throw error;
			}
		},
	};
}

/** Resolves on the first `event` the emitter sends, with its arguments. */
export function nextEvent(
	emitter: NodeJS.EventEmitter,
	...events: string[]
): Promise<{ event: string; args: unknown[] }> {
	return new Promise((resolve) => {
		const handlers = events.map((event) => {
			const fn = (...args: unknown[]) => {
				for (const [e, f] of handlers) emitter.off(e, f);
				resolve({ event, args });
			};
			emitter.on(event, fn);
			return [event, fn] as const;
		});
	});
}

/** Collects every emission of `events` in order. */
export function record(
	emitter: NodeJS.EventEmitter,
	...events: string[]
): Array<[string, ...unknown[]]> {
	const seen: Array<[string, ...unknown[]]> = [];
	for (const event of events) {
		emitter.on(event, (...args: unknown[]) => seen.push([event, ...args]));
	}
	return seen;
}
