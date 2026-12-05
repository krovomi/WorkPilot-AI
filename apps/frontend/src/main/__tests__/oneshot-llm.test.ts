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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	app: {
		isPackaged: false,
		getPath: (_: string): string => "/nonexistent-user-data",
		getAppPath: () => "/nonexistent-app",
	},
	apiProfileEnv: {} as Record<string, string>,
	bestProfileEnv: { CLAUDE_CODE_OAUTH_TOKEN: "oauth-test-0000" } as Record<string, string>,
	providerEnv: vi.fn((_provider?: string): Record<string, string> => ({})),
	detectRateLimit: vi.fn((_text: string) => ({ isRateLimited: false })),
	backendEnv: {} as Record<string, string>,
	warn: vi.fn(),
	noFileExists: false,
}));

vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return {
		...real,
		existsSync: (p: string) => (h.noFileExists ? false : real.existsSync(p)),
	};
});

vi.mock("electron", () => ({ app: h.app }));
vi.mock("../app-logger", () => ({ logger: { warn: h.warn } }));
vi.mock("../agent/env-utils", () => ({
	getOAuthModeClearVars: (env: Record<string, string>) =>
		Object.keys(env).length ? {} : { ANTHROPIC_API_KEY: "" },
}));
vi.mock("../python-env-manager", () => ({ getConfiguredPythonPath: () => process.execPath }));
vi.mock("../rate-limit-detector", () => ({
	detectRateLimit: h.detectRateLimit,
	createSDKRateLimitInfo: (source: string, detection: unknown) => ({ source, detection }),
	getBestAvailableProfileEnv: () => ({ env: h.bestProfileEnv }),
}));
vi.mock("../services/credential-manager", () => ({
	credentialManager: { getEnvironmentVariables: h.providerEnv },
}));
vi.mock("../services/profile", () => ({ getAPIProfileEnv: async () => h.apiProfileEnv }));
vi.mock("../source-env", () => ({ loadBackendEnv: () => h.backendEnv }));

import { runOneShotLLM } from "../oneshot-llm";

/**
 * A stand-in for `oneshot_completion_runner.py`, run by node: it reads the
 * input file, records it and the env it got, and answers as the prompt says.
 * The prompt is a JSON script: { out: [chunks], err, code, sleepMs }.
 */
const STAND_IN = `
const fs = require("node:fs");
const path = require("node:path");
const input = JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--input") + 1], "utf-8"));
fs.writeFileSync(path.join(__dirname, "seen.json"), JSON.stringify({
  input, cwd: process.cwd(), inputFile: process.argv[process.argv.indexOf("--input") + 1],
  env: { SELECTED_LLM_PROVIDER: process.env.SELECTED_LLM_PROVIDER, CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN,
         PYTHONUTF8: process.env.PYTHONUTF8, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, FROM_DOTENV: process.env.FROM_DOTENV },
}));
const script = JSON.parse(input.prompt);
let i = 0;
const next = () => {
  if (i < (script.out || []).length) { process.stdout.write(script.out[i++]); setTimeout(next, 5); return; }
  if (script.err) process.stderr.write(script.err);
  setTimeout(() => process.exit(script.code || 0), script.sleepMs || 0);
};
next();
`;

describe("runOneShotLLM", () => {
	let backend: string;

	beforeEach(() => {
		// Resolved: the runner reads its cwd resolved (/private/var/… for /var/… on macOS).
		backend = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-oneshot-test-")));
		mkdirSync(path.join(backend, "runners"));
		writeFileSync(path.join(backend, "runners", "spec_runner.py"), "", "utf-8");
		writeFileSync(
			path.join(backend, "runners", "oneshot_completion_runner.py"),
			STAND_IN,
			"utf-8",
		);
		h.app.isPackaged = false;
		h.apiProfileEnv = {};
		h.backendEnv = {};
		h.providerEnv.mockReset().mockReturnValue({});
		h.detectRateLimit.mockReset().mockReturnValue({ isRateLimited: false });
		h.warn.mockReset();
	});

	afterEach(() => {
		rmSync(backend, { recursive: true, force: true });
	});

	function run(script: Record<string, unknown>, extra = {}) {
		return runOneShotLLM({
			prompt: JSON.stringify(script),
			autoBuildSourcePath: backend,
			pythonPath: process.execPath,
			...extra,
		});
	}

	const seen = () =>
		JSON.parse(readFileSync(path.join(backend, "runners", "seen.json"), "utf-8"));

	it("returns the text after the result marker and cleans its input file", async () => {
		const text = await run({ out: ["log line\n", "__ONESHOT_RESULT__:  the answer \n"] });
		expect(text).toBe("the answer");
		const s = seen();
		expect(s.cwd).toBe(backend);
		expect(existsSync(s.inputFile)).toBe(false);
		expect(s.input).toEqual({ prompt: expect.any(String) });
		expect(s.env.PYTHONUTF8).toBe("1");
		// No API profile: the best OAuth profile authenticates the Claude provider.
		expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("oauth-test-0000");
		expect(s.env.ANTHROPIC_API_KEY).toBe("");
	});

	it("passes every option to the runner and layers the provider's credentials last", async () => {
		h.apiProfileEnv = { ANTHROPIC_BASE_URL: "http://proxy" };
		h.backendEnv = { FROM_DOTENV: "yes", SELECTED_LLM_PROVIDER: "claude" };
		h.providerEnv.mockReturnValue({ SELECTED_LLM_PROVIDER: "openai" });
		await run(
			{ out: ["__ONESHOT_RESULT__:ok"] },
			{
				systemPrompt: "be brief",
				provider: "openai",
				model: "gpt-x",
				requireProvider: true,
				projectDir: "/p",
				specDir: "/p/spec",
				onDelta: () => {},
			},
		);
		const s = seen();
		expect(s.input).toMatchObject({
			stream: true,
			system_prompt: "be brief",
			provider: "openai",
			model: "gpt-x",
			require_provider: true,
			project_dir: "/p",
			spec_dir: "/p/spec",
		});
		expect(h.providerEnv).toHaveBeenCalledWith("openai");
		expect(s.env.SELECTED_LLM_PROVIDER).toBe("openai");
		expect(s.env.FROM_DOTENV).toBe("yes");
		// An API profile is active: no OAuth profile env.
		expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
	});

	it("still runs when the provider's credentials cannot be read", async () => {
		h.providerEnv.mockImplementation(() => {
			throw new Error("locked");
		});
		expect(await run({ out: ["__ONESHOT_RESULT__:ok"] })).toBe("ok");
		expect(h.warn).toHaveBeenCalledWith(
			"[OneShotLLM] Could not read provider env:",
			expect.any(Error),
		);
	});

	it("streams deltas and usage, even when a marker line is split across reads", async () => {
		const deltas: string[] = [];
		const usages: unknown[] = [];
		const text = await run(
			{
				out: [
					'__ONESHOT_DELTA__:"Hel',
					'lo"\n__ONESHOT_DELTA__:""\n__ONESHOT_DELTA__:not json\n',
					'__ONESHOT_USAGE__:{"input_tokens": 12, "output_tokens": 3.5, "cost_usd": "x"}\n',
					"__ONESHOT_RESULT__:Hello\n",
				],
			},
			{ onDelta: (c: string) => deltas.push(c), onUsage: (u: unknown) => usages.push(u) },
		);
		expect(text).toBe("Hello");
		expect(deltas).toEqual(["Hello"]);
		expect(usages).toEqual([{ inputTokens: 12, outputTokens: 3.5, costUsd: 0 }]);
	});

	it("reports the runner's redacted reason, then stderr, then the exit code", async () => {
		const reasons: string[] = [];
		const onFailure = (r: string) => reasons.push(r);
		expect(
			await run(
				{
					out: [
						'__ONESHOT_ERROR__:{"message": "Quota reached"}\n',
						'__ONESHOT_ERROR__:{"message": ""}\n',
					],
					err: "raw provider text",
					code: 1,
				},
				{ onFailure },
			),
		).toBeNull();
		expect(
			await run({ err: "first\nlast line\n", code: 2 }, { onFailure }),
		).toBeNull();
		expect(await run({ code: 3 }, { onFailure })).toBeNull();
		// Exit 0 without a result marker is a failure too.
		expect(await run({ out: ["nothing"] }, { onFailure })).toBeNull();
		expect(reasons).toEqual([
			"Quota reached",
			"last line",
			"Generation failed (exit 3)",
			"Generation failed (exit 0)",
		]);
	});

	it("reports a rate limit only when asked to and when one is detected", async () => {
		const onRateLimit = vi.fn();
		h.detectRateLimit.mockReturnValueOnce({ isRateLimited: false });
		await run({ err: "slow down", code: 1 }, { rateLimitSource: "title", onRateLimit });
		expect(onRateLimit).not.toHaveBeenCalled();

		h.detectRateLimit.mockReturnValueOnce({ isRateLimited: true });
		await run({ err: "limit", code: 1 }, { rateLimitSource: "title", onRateLimit });
		expect(onRateLimit).toHaveBeenCalledWith({
			source: "title",
			detection: { isRateLimited: true },
		});
		expect(h.detectRateLimit).toHaveBeenLastCalledWith("\nlimit");

		// Without a source nothing is scanned.
		h.detectRateLimit.mockClear();
		await run({ code: 1 }, { onRateLimit });
		expect(h.detectRateLimit).not.toHaveBeenCalled();
	});

	it("kills a runner past its timeout and says how long it waited", async () => {
		const onFailure = vi.fn();
		const text = await run({ sleepMs: 5000 }, { timeoutMs: 300, onFailure });
		expect(text).toBeNull();
		expect(onFailure).toHaveBeenCalledWith("Timed out after 0s");
		expect(h.warn).toHaveBeenCalledWith("[OneShotLLM] Generation timed out");
	});

	it("stops on an abort signal, before or during the run", async () => {
		const onFailure = vi.fn();
		const before = new AbortController();
		before.abort();
		expect(await run({ sleepMs: 5000 }, { signal: before.signal, onFailure })).toBeNull();

		const during = new AbortController();
		const pending = run({ sleepMs: 5000 }, { signal: during.signal, onFailure });
		setTimeout(() => during.abort(), 100);
		expect(await pending).toBeNull();
		expect(onFailure.mock.calls).toEqual([["Stopped"], ["Stopped"]]);
	});

	it("reports an interpreter that cannot start", async () => {
		const onFailure = vi.fn();
		const text = await run(
			{},
			{ pythonPath: path.join(backend, "no-such-python"), debugLabel: "T", onFailure },
		);
		expect(text).toBeNull();
		expect(onFailure).toHaveBeenCalledWith(expect.stringContaining("ENOENT"));
		expect(h.warn).toHaveBeenCalledWith("[T] Process error:", expect.any(String));
	});

	it("gives up without a runner", async () => {
		rmSync(path.join(backend, "runners", "oneshot_completion_runner.py"));
		expect(await run({})).toBeNull();
		expect(h.warn).toHaveBeenCalledWith(
			expect.stringContaining("[OneShotLLM] One-shot runner not found at"),
		);
	});

	it("gives up when the input file cannot be written", async () => {
		const realTmp = process.env.TMPDIR;
		const blocked = path.join(backend, "not-a-dir");
		writeFileSync(blocked, "", "utf-8");
		process.env.TMPDIR = blocked;
		process.env.TMP = blocked;
		process.env.TEMP = blocked;
		try {
			expect(await run({})).toBeNull();
		} finally {
			if (realTmp === undefined) delete process.env.TMPDIR;
			else process.env.TMPDIR = realTmp;
			delete process.env.TMP;
			delete process.env.TEMP;
		}
		expect(h.warn).toHaveBeenCalledWith(
			"[OneShotLLM] Could not write runner input:",
			expect.any(Error),
		);
	});

	describe("finding the backend", () => {
		it("ignores an override that is not a backend and falls back to the source tree", async () => {
			// apps/frontend/src/main → apps/backend has the real runners.
			const text = await runOneShotLLM({
				prompt: "x",
				autoBuildSourcePath: path.join(backend, "elsewhere"),
				pythonPath: path.join(backend, "no-such-python"),
			});
			expect(text).toBeNull();
			expect(h.warn).toHaveBeenCalledWith(
				"[OneShotLLM] Process error:",
				expect.any(String),
			);
		});

		it("prefers the user's backend-source copy in a packaged app", async () => {
			h.app.isPackaged = true;
			const userData = mkdtempSync(path.join(tmpdir(), "wp-oneshot-ud-"));
			const copy = path.join(userData, "backend-source");
			mkdirSync(path.join(copy, "runners"), { recursive: true });
			writeFileSync(path.join(copy, "runners", "spec_runner.py"), "", "utf-8");
			writeFileSync(path.join(copy, "runners", "oneshot_completion_runner.py"), STAND_IN, "utf-8");
			const realGetPath = h.app.getPath;
			h.app.getPath = () => userData;
			try {
				const text = await runOneShotLLM({
					prompt: JSON.stringify({ out: ["__ONESHOT_RESULT__:packaged"] }),
					pythonPath: process.execPath,
				});
				expect(text).toBe("packaged");
			} finally {
				h.app.getPath = realGetPath;
				rmSync(userData, { recursive: true, force: true });
			}
		});

		it("looks in the packaged resources, then in the source tree", async () => {
			h.app.isPackaged = true;
			const realResources = process.resourcesPath;
			const resources = mkdtempSync(path.join(tmpdir(), "wp-oneshot-res-"));
			Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
			try {
				// Resources has no backend: the source tree's (real) one is used.
				const onFailure = vi.fn();
				await runOneShotLLM({
					prompt: "x",
					pythonPath: path.join(backend, "no-such-python"),
					onFailure,
				});
				expect(onFailure).toHaveBeenCalled();

				mkdirSync(path.join(resources, "backend", "runners"), { recursive: true });
				writeFileSync(path.join(resources, "backend", "runners", "spec_runner.py"), "", "utf-8");
				writeFileSync(
					path.join(resources, "backend", "runners", "oneshot_completion_runner.py"),
					STAND_IN,
					"utf-8",
				);
				const text = await runOneShotLLM({
					prompt: JSON.stringify({ out: ["__ONESHOT_RESULT__:bundled"] }),
					pythonPath: process.execPath,
				});
				expect(text).toBe("bundled");
			} finally {
				Object.defineProperty(process, "resourcesPath", {
					value: realResources,
					configurable: true,
				});
				rmSync(resources, { recursive: true, force: true });
			}
		});

		it("returns null when no backend exists anywhere", async () => {
			const cwd = process.cwd();
			const empty = mkdtempSync(path.join(tmpdir(), "wp-oneshot-cwd-"));
			h.noFileExists = true;
			try {
				process.chdir(empty);
				expect(await runOneShotLLM({ prompt: "x" })).toBeNull();
				expect(h.warn).toHaveBeenCalledWith("[OneShotLLM] Backend source path not found");
			} finally {
				h.noFileExists = false;
				process.chdir(cwd);
				rmSync(empty, { recursive: true, force: true });
			}
		});
	});
});
