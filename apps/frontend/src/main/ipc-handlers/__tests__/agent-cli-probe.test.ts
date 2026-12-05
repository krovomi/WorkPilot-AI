/**
 * Agent CLIs: the version comes from `--version` of an executable found on a
 * secure path, never through a shell; an ACP agent is started, sent
 * `initialize` and stopped once it answered, refused, went quiet or ended;
 * the channels hand the tool to these checks, to the installer and to the
 * updater.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeProcess, type FakeProcess } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	found: null as string | null,
	shell: false,
	secure: true,
	envThrows: false,
	path: "/usr/local/bin::/opt/bin" as string | undefined,
	execFile: vi.fn(),
	spawn: vi.fn(),
	install: vi.fn(async (..._args: unknown[]) => ({ ok: "install" })),
	updateCheck: vi.fn(async (..._args: unknown[]) => ({ ok: "check" })),
	update: vi.fn(async (..._args: unknown[]) => ({ ok: "update" })),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ execFile: h.execFile, spawn: h.spawn }));
vi.mock("../../env-utils", () => ({
	getAugmentedEnv: () => {
		if (h.envThrows) throw "env unreadable";
		return h.path === undefined ? {} : { PATH: h.path };
	},
}));
vi.mock("../../platform", () => ({
	findExecutable: vi.fn(() => h.found),
	getPathDelimiter: () => ":",
	isSecurePath: () => h.secure,
	requiresShell: () => h.shell,
}));
vi.mock("../agent-cli-install", () => ({ installAgentCli: h.install }));
vi.mock("../cli-update", () => ({ checkCliUpdate: h.updateCheck, updateCli: h.update }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { findExecutable } from "../../platform";
import { checkAgentCli, probeAcpAgent, registerAgentCliHandlers } from "../agent-cli-handlers";

const initializeAnswer = { protocolVersion: 1, agentInfo: { name: "gemini", version: "0.9.0" } };
let proc: FakeProcess;

/** The ACP agent the next spawn starts, left running for the test to drive. */
function agent(): FakeProcess {
	proc = fakeProcess({ hang: true });
	h.spawn.mockImplementationOnce(() => proc);
	return proc;
}
const say = (text: string) => proc.stdout.emit("data", Buffer.from(text));

beforeEach(() => {
	h.handlers.clear();
	h.found = "/usr/local/bin/gemini";
	h.shell = false;
	h.secure = true;
	h.envThrows = false;
	h.path = "/usr/local/bin::/opt/bin";
	h.execFile.mockReset();
	h.spawn.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("checkAgentCli", () => {
	it("reads the version of the executable found on the PATH", async () => {
		h.found = "/usr/local/bin/opencode";
		h.execFile.mockImplementation((_file, _args, _opts, cb) => cb(null, { stdout: "opencode ", stderr: "1.4.2\n" }));
		await expect(checkAgentCli("opencode")).resolves.toEqual({ tool: "opencode", installed: true, version: "1.4.2" });
		expect(findExecutable).toHaveBeenCalledWith("opencode", ["/usr/local/bin", "/opt/bin"]);
		expect(h.execFile.mock.calls[0].slice(0, 2)).toEqual(["/usr/local/bin/opencode", ["--version"]]);
		expect(h.execFile.mock.calls[0][2]).toMatchObject({ timeout: 5000, windowsHide: true });
	});

	it("says installed without a version for a shell launcher, an insecure path or a failing --version", async () => {
		h.shell = true;
		await expect(checkAgentCli("pi")).resolves.toEqual({ tool: "pi", installed: true, version: undefined });
		h.shell = false;
		h.secure = false;
		await expect(checkAgentCli("pi")).resolves.toEqual({ tool: "pi", installed: true, version: undefined });
		h.secure = true;
		h.execFile.mockImplementation((_file, _args, _opts, cb) => cb(new Error("timeout")));
		await expect(checkAgentCli("pi")).resolves.toEqual({ tool: "pi", installed: true, version: undefined });
		expect(h.execFile).toHaveBeenCalledTimes(1);
	});

	it("looks only in the default places when the environment has no PATH", async () => {
		h.path = undefined;
		h.found = null;
		await expect(checkAgentCli("antigravity")).resolves.toEqual({ tool: "antigravity", installed: false });
		await expect(probeAcpAgent("gemini-cli")).resolves.toEqual({ tool: "gemini-cli", error: "not_installed" });
		expect(vi.mocked(findExecutable).mock.calls.slice(-2)).toEqual([
			["agy", []],
			["gemini", []],
		]);
	});

	it("answers a failure to look for the executable", async () => {
		h.envThrows = true;
		await expect(checkAgentCli("pi")).resolves.toEqual({ tool: "pi", installed: false, error: "env unreadable" });
		h.envThrows = false;
		vi.mocked(findExecutable).mockImplementationOnce(() => {
			throw new Error("EACCES");
		});
		await expect(checkAgentCli("pi")).resolves.toEqual({ tool: "pi", installed: false, error: "EACCES" });
	});
});

describe("probeAcpAgent", () => {
	it("refuses a tool that is not an ACP agent, or one not found", async () => {
		await expect(probeAcpAgent("opencode")).resolves.toEqual({ tool: "gemini-cli", error: "failed" });
		await expect(probeAcpAgent("rm")).resolves.toEqual({ tool: "gemini-cli", error: "failed" });
		h.found = null;
		await expect(probeAcpAgent("gemini-cli")).resolves.toEqual({ tool: "gemini-cli", error: "not_installed" });
	});

	it("starts no shell launcher and no executable outside a secure path", async () => {
		h.shell = true;
		await expect(probeAcpAgent("gemini-cli")).resolves.toEqual({ tool: "gemini-cli", error: "shell_launcher" });
		h.shell = false;
		h.secure = false;
		await expect(probeAcpAgent("gemini-cli")).resolves.toEqual({ tool: "gemini-cli", error: "shell_launcher" });
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("sends initialize, reads the declaration across chunks and stops the agent", async () => {
		agent();
		const pending = probeAcpAgent("gemini-cli");
		expect(h.spawn).toHaveBeenCalledWith("/usr/local/bin/gemini", ["--acp"], {
			env: { PATH: "/usr/local/bin::/opt/bin" },
			stdio: ["pipe", "pipe", "ignore"],
			windowsHide: true,
		});
		expect(JSON.parse(proc.stdin.written[0])).toMatchObject({ id: 0, method: "initialize" });
		say('\nnot json\n{"id":5,"result":{}}\n{"id":0,"res');
		say(`ult":${JSON.stringify(initializeAnswer)}}\n`);
		await expect(pending).resolves.toMatchObject({
			tool: "gemini-cli",
			declared: { name: "gemini", version: "0.9.0", protocolVersion: 1 },
		});
		expect(proc.signals).toEqual(["SIGTERM"]);
		// Anything after the answer changes nothing.
		proc.finish(0);
	});

	it("says not ACP when initialize is refused or the output grows past 1 MB", async () => {
		agent();
		let pending = probeAcpAgent("gemini-cli");
		say('{"id":0,"error":{"code":-32601}}\n');
		await expect(pending).resolves.toEqual({ tool: "gemini-cli", error: "not_acp" });
		agent();
		pending = probeAcpAgent("gemini-cli");
		say("x".repeat(1_000_001));
		await expect(pending).resolves.toEqual({ tool: "gemini-cli", error: "not_acp" });
	});

	it("says no answer when the agent ends or stays quiet for 15 s, and failed when it cannot start", async () => {
		agent();
		let pending = probeAcpAgent("gemini-cli");
		proc.finish(1);
		await expect(pending).resolves.toEqual({ tool: "gemini-cli", error: "no_answer" });
		agent();
		pending = probeAcpAgent("gemini-cli");
		proc.emit("error", new Error("EACCES"));
		await expect(pending).resolves.toEqual({ tool: "gemini-cli", error: "failed" });
		vi.useFakeTimers();
		agent();
		pending = probeAcpAgent("gemini-cli");
		await vi.advanceTimersByTimeAsync(15_000);
		await expect(pending).resolves.toEqual({ tool: "gemini-cli", error: "no_answer" });
	});
});

describe("agent CLI channels", () => {
	it("hand the tool to the check, the probe, the installer and the updater", async () => {
		registerAgentCliHandlers();
		const call = (channel: string) => h.handlers.get(channel)?.({}, "pi");
		h.found = null;
		await expect(call(IPC_CHANNELS.AGENT_CLI_CHECK)).resolves.toEqual({ tool: "pi", installed: false });
		await expect(call(IPC_CHANNELS.AGENT_CLI_PROBE_ACP)).resolves.toEqual({ tool: "gemini-cli", error: "failed" });
		await expect(call(IPC_CHANNELS.AGENT_CLI_INSTALL)).resolves.toEqual({ ok: "install" });
		await expect(call(IPC_CHANNELS.AGENT_CLI_UPDATE_CHECK)).resolves.toEqual({ ok: "check" });
		await expect(call(IPC_CHANNELS.AGENT_CLI_UPDATE)).resolves.toEqual({ ok: "update" });
		for (const fn of [h.install, h.updateCheck, h.update]) expect(fn).toHaveBeenCalledWith("pi", checkAgentCli);
	});
});
