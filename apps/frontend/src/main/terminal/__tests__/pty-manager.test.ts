// @vitest-environment node
/** The PTY layer: which shell starts, what it inherits, and how writes, resizes and exits behave. */
import type * as pty from "@lydell/node-pty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { TerminalProcess } from "../types";

const h = vi.hoisted(() => ({
	spawn: vi.fn((..._args: unknown[]) => ({ pid: 7 })),
	settings: {} as Record<string, unknown> | undefined,
	windows: false,
	shellPaths: {} as Record<string, string[]>,
	existing: new Set<string>(),
	send: vi.fn(),
	profileEnv: vi.fn(() => ({ CLAUDE_CONFIG_DIR: "/profiles/work" })),
}));

vi.mock("@lydell/node-pty", () => ({ spawn: h.spawn }));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => h.settings }));
vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({ getActiveProfileEnv: h.profileEnv }),
}));
vi.mock("../../ipc-handlers/utils", () => ({ safeSendToRenderer: h.send }));
vi.mock("../../platform", () => ({
	isWindows: () => h.windows,
	getWindowsShellPaths: () => h.shellPaths,
}));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return { ...actual, existsSync: (p: string) => h.existing.has(p) };
});

import {
	getActiveProfileEnv,
	getIsShuttingDown,
	killPty,
	resizePty,
	setShuttingDown,
	setupPtyHandlers,
	spawnPtyProcess,
	waitForPtyExit,
	writeToPty,
} from "../pty-manager";

function lastSpawn() {
	const [shell, args, options] = h.spawn.mock.calls.at(-1) as [
		string,
		string[],
		{ cwd: string; env: Record<string, string> },
	];
	return { shell, args, options };
}

type FakePty = pty.IPty & {
	emitData: (d: string) => void;
	emitExit: (code: number) => void;
	written: string[];
};

function fakePty(): FakePty {
	let onData: (d: string) => void = () => undefined;
	let onExit: (e: { exitCode: number }) => void = () => undefined;
	const written: string[] = [];
	return {
		pid: 1,
		cols: 80,
		rows: 24,
		written,
		write: vi.fn((d: string) => {
			written.push(d);
		}),
		resize: vi.fn(),
		kill: vi.fn(),
		onData: vi.fn((cb) => {
			onData = cb;
			return { dispose: vi.fn() };
		}),
		onExit: vi.fn((cb) => {
			onExit = cb;
			return { dispose: vi.fn() };
		}),
		emitData: (d: string) => onData(d),
		emitExit: (code: number) => onExit({ exitCode: code }),
	} as unknown as FakePty;
}

function terminal(id = "t1", p: pty.IPty = fakePty()): TerminalProcess {
	return {
		id,
		pty: p,
		outputBuffer: "",
		isClaudeMode: false,
		title: "Terminal 1",
		cwd: "/work",
	};
}

const flush = () => new Promise((r) => setImmediate(r));
async function settle(rounds = 40) {
	for (let i = 0; i < rounds; i++) await flush();
}

beforeEach(() => {
	h.spawn.mockClear();
	h.send.mockClear();
	h.settings = {};
	h.windows = false;
	h.shellPaths = {};
	h.existing = new Set();
	setShuttingDown(false);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe("spawnPtyProcess", () => {
	it("starts the user's login shell on Unix without DEBUG or an API key", () => {
		vi.stubEnv("SHELL", "/bin/bash");
		vi.stubEnv("DEBUG", "1");
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-0000");
		const result = spawnPtyProcess("/work", 100, 30, { EXTRA: "yes" });
		const { shell, args, options } = lastSpawn();
		expect(shell).toBe("/bin/bash");
		expect(args).toEqual(["-l"]);
		expect(options.cwd).toBe("/work");
		expect(options.env.DEBUG).toBeUndefined();
		expect(options.env.ANTHROPIC_API_KEY).toBeUndefined();
		expect(options.env).toMatchObject({
			EXTRA: "yes",
			TERM: "xterm-256color",
			COLORTERM: "truecolor",
			PROMPT_EOL_MARK: "",
		});
		expect(result.shellType).toBeUndefined();
	});

	it("falls back to zsh and the home folder", () => {
		vi.stubEnv("SHELL", "");
		h.settings = undefined;
		spawnPtyProcess("", 80, 24);
		const { shell, options } = lastSpawn();
		expect(shell).toBe("/bin/zsh");
		expect(options.cwd).toBeTruthy();
		expect(options.cwd).not.toBe("");
	});

	it("uses COMSPEC on Windows by default", () => {
		h.windows = true;
		vi.stubEnv("COMSPEC", "C:\\Windows\\System32\\cmd.exe");
		const result = spawnPtyProcess("C:\\work", 80, 24);
		expect(lastSpawn().shell).toBe("C:\\Windows\\System32\\cmd.exe");
		expect(lastSpawn().args).toEqual([]);
		expect(result.shellType).toBe("cmd");
	});

	it("falls back to cmd.exe when COMSPEC is unset", () => {
		h.windows = true;
		vi.stubEnv("COMSPEC", "");
		h.settings = { preferredTerminal: "system" };
		expect(spawnPtyProcess("C:\\work", 80, 24).shellType).toBe("cmd");
		expect(lastSpawn().shell).toBe("cmd.exe");
	});

	it("picks the first installed shell of the preferred terminal", () => {
		h.windows = true;
		h.settings = { preferredTerminal: "powershell" };
		h.shellPaths = {
			powershell: [
				"C:\\missing\\pwsh.exe",
				"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
			],
		};
		h.existing.add("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
		const result = spawnPtyProcess("C:\\work", 80, 24);
		expect(lastSpawn().shell).toContain("powershell.exe");
		// PowerShell 5.1 chains commands with ';', not '&&'.
		expect(result.shellType).toBe("powershell");
	});

	it("treats PowerShell 7 like cmd", () => {
		h.windows = true;
		h.settings = { preferredTerminal: "pwsh" };
		h.shellPaths = { pwsh: ["C:\\Program Files\\PowerShell\\7\\pwsh.exe"] };
		h.existing.add("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
		expect(spawnPtyProcess("C:\\work", 80, 24).shellType).toBe("cmd");
	});

	it("falls back to COMSPEC when the preferred terminal is missing or unknown", () => {
		h.windows = true;
		vi.stubEnv("COMSPEC", "");
		h.settings = { preferredTerminal: "gitbash" };
		h.shellPaths = { gitbash: ["C:\\Git\\bin\\bash.exe"] };
		spawnPtyProcess("C:\\work", 80, 24);
		expect(lastSpawn().shell).toBe("cmd.exe");

		vi.stubEnv("COMSPEC", "C:\\cmd.exe");
		h.settings = { preferredTerminal: "unknown-term" };
		spawnPtyProcess("C:\\work", 80, 24);
		expect(lastSpawn().shell).toBe("C:\\cmd.exe");
	});
});

describe("setupPtyHandlers", () => {
	it("keeps the last 100 KB of output and forwards each chunk", () => {
		const p = fakePty();
		const t = terminal("t1", p);
		const onData = vi.fn();
		setupPtyHandlers(t, new Map([["t1", t]]), () => null, onData, vi.fn());
		p.emitData("a".repeat(99_999));
		p.emitData("bc");
		expect(t.outputBuffer).toHaveLength(100_000);
		expect(t.outputBuffer.endsWith("bc")).toBe(true);
		expect(onData).toHaveBeenLastCalledWith(t, "bc");
		expect(h.send).toHaveBeenLastCalledWith(
			expect.any(Function),
			IPC_CHANNELS.TERMINAL_OUTPUT,
			"t1",
			"bc",
		);
	});

	it("reports the exit and forgets the terminal", () => {
		const p = fakePty();
		const t = terminal("t1", p);
		const terminals = new Map([["t1", t]]);
		const onExit = vi.fn();
		setupPtyHandlers(t, terminals, () => null, vi.fn(), onExit);
		p.emitExit(3);
		expect(h.send).toHaveBeenCalledWith(
			expect.any(Function),
			IPC_CHANNELS.TERMINAL_EXIT,
			"t1",
			3,
		);
		expect(onExit).toHaveBeenCalledWith(t);
		expect(terminals.has("t1")).toBe(false);
	});

	it("never removes a newer terminal that reused the same id", () => {
		const p = fakePty();
		const old = terminal("t1", p);
		const newer = terminal("t1");
		const terminals = new Map([["t1", newer]]);
		setupPtyHandlers(old, terminals, () => null, vi.fn(), vi.fn());
		p.emitExit(0);
		expect(terminals.get("t1")).toBe(newer);
	});

	it("does nothing during shutdown, but still releases a waiting destroy", async () => {
		const p = fakePty();
		const t = terminal("t1", p);
		const terminals = new Map([["t1", t]]);
		const onData = vi.fn();
		const onExit = vi.fn();
		setupPtyHandlers(t, terminals, () => null, onData, onExit);
		setShuttingDown(true);
		expect(getIsShuttingDown()).toBe(true);
		const waiting = waitForPtyExit("t1", 60_000);
		p.emitData("late output");
		p.emitExit(0);
		await waiting;
		expect(t.outputBuffer).toBe("");
		expect(onData).not.toHaveBeenCalled();
		expect(onExit).not.toHaveBeenCalled();
		expect(h.send).not.toHaveBeenCalled();
		expect(terminals.has("t1")).toBe(true);
	});
});

describe("waitForPtyExit", () => {
	it("resolves on its own after the platform timeout", async () => {
		vi.useFakeTimers();
		let done = false;
		void waitForPtyExit("unix").then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(499);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);

		h.windows = true;
		done = false;
		void waitForPtyExit("win").then(() => {
			done = true;
		});
		await vi.advanceTimersByTimeAsync(1_999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toBe(true);
	});
});

describe("writeToPty", () => {
	it("writes a short command at once", async () => {
		const t = terminal();
		writeToPty(t, "ls\r");
		await settle(2);
		expect((t.pty as FakePty).written).toEqual(["ls\r"]);
	});

	it("splits a long command into 100-byte chunks, in order with later writes", async () => {
		const t = terminal();
		const long = "x".repeat(1_050);
		writeToPty(t, long);
		writeToPty(t, "after\r");
		await settle();
		const written = (t.pty as FakePty).written;
		expect(written.slice(0, 11).every((c) => c.length <= 100)).toBe(true);
		expect(written.slice(0, 11).join("")).toBe(long);
		expect(written.at(-1)).toBe("after\r");
	});

	it("swallows a failed write and keeps serving the next one", async () => {
		const t = terminal();
		const p = t.pty as FakePty;
		(p.write as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
			throw new Error("EIO");
		});
		writeToPty(t, "boom");
		writeToPty(t, "ok");
		await settle(4);
		expect(p.written).toEqual(["ok"]);
	});

	it("stops a chunked write when the chunk fails or the PTY is gone", async () => {
		const failing = terminal("a");
		(failing.pty.write as ReturnType<typeof vi.fn>).mockImplementation(() => {
			throw new Error("EIO");
		});
		writeToPty(failing, "y".repeat(2_000));
		await settle();
		expect(failing.pty.write).toHaveBeenCalledTimes(1);

		const gone = terminal("b");
		writeToPty(gone, "z".repeat(2_000));
		(gone as { pty: unknown }).pty = undefined;
		await settle();
		// Nothing thrown: the queue for "b" is released.
		const again = terminal("b");
		writeToPty(again, "next");
		await settle(4);
		expect((again.pty as FakePty).written).toEqual(["next"]);
	});
});

describe("resizePty", () => {
	it("refuses impossible sizes", () => {
		const t = terminal();
		for (const [c, r] of [
			[0, 10],
			[10, -1],
			[Number.NaN, 10],
			[10, Number.POSITIVE_INFINITY],
		]) {
			expect(resizePty(t, c, r)).toBe(false);
		}
		expect(t.pty.resize).not.toHaveBeenCalled();
	});

	it("resizes, and reports a PTY that refuses", () => {
		const t = terminal();
		expect(resizePty(t, 120, 40)).toBe(true);
		expect(t.pty.resize).toHaveBeenCalledWith(120, 40);
		(t.pty.resize as ReturnType<typeof vi.fn>).mockImplementation(() => {
			throw new Error("closed");
		});
		expect(resizePty(t, 90, 20)).toBe(false);
	});
});

describe("killPty", () => {
	it("kills right away when nobody waits", () => {
		const t = terminal();
		expect(killPty(t)).toBeUndefined();
		expect(t.pty.kill).toHaveBeenCalled();
	});

	it("resolves once the PTY reports its exit", async () => {
		const p = fakePty();
		const t = terminal("k1", p);
		setupPtyHandlers(t, new Map([["k1", t]]), () => null, vi.fn(), vi.fn());
		const exited = killPty(t, true);
		p.emitExit(0);
		await expect(exited).resolves.toBeUndefined();
	});

	it("rethrows a failed kill without leaving a pending wait", async () => {
		vi.useFakeTimers();
		const t = terminal("k2");
		(t.pty.kill as ReturnType<typeof vi.fn>).mockImplementation(() => {
			throw new Error("ESRCH");
		});
		expect(() => killPty(t, true)).toThrow("ESRCH");
		// A later exit of the same id finds nothing to resolve.
		const p = fakePty();
		const again = terminal("k2", p);
		setupPtyHandlers(again, new Map(), () => null, vi.fn(), vi.fn());
		expect(() => p.emitExit(0)).not.toThrow();
	});
});

describe("getActiveProfileEnv", () => {
	it("returns the active Claude profile's environment", () => {
		expect(getActiveProfileEnv()).toEqual({ CLAUDE_CONFIG_DIR: "/profiles/work" });
	});
});
