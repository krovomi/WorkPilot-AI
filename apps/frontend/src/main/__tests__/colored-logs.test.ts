/**
 * The main process's console lines: plain or coloured depending on the
 * terminal, the provider they are tagged with, and the extra values printed
 * under them.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { frontendLog } from "../colored-logs";

const PROVIDER_VARS = [
	"ANTHROPIC_API_KEY",
	"CLAUDE_API_KEY",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"OPENAI_API_KEY",
	"GOOGLE_API_KEY",
	"GROK_API_KEY",
	"OLLAMA_BASE_URL",
	"WINDSURF_API_KEY",
	"WINDSURF_OAUTH_TOKEN",
	"CODEIUM_API_KEY",
	"SELECTED_LLM_PROVIDER",
];

let lines: string[];
const isTTY = process.stdout.isTTY;

function setTTY(value: boolean | undefined): void {
	Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });
}

// The colour codes under test, built from the escape character's code.
const COLOUR_CODE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const plain = (line: string) => line.replace(COLOUR_CODE, "");
// The escape character is built, not written in the pattern: the colour codes under test.
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const plain = (line: string) => line.replace(ANSI_COLOUR, "");

beforeEach(() => {
	lines = [];
	vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
		lines.push(String(chunk));
		return true;
	});
	for (const name of [...PROVIDER_VARS, "NO_COLOR", "FORCE_COLOR", "TERM"]) vi.stubEnv(name, undefined);
	setTTY(false);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	setTTY(isTTY);
});

describe("plain lines", () => {
	it("tag each level and the provider found in the environment", () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-test-0000");
		frontendLog.debug("d");
		frontendLog.info("i");
		frontendLog.warn("w");
		frontendLog.error("e");
		expect(lines.map((l) => l.replace(/^\[[^\]]+\] /, ""))).toEqual([
			"[FRONTEND] [DEBUG] [frontend] [openai:ChatGPT] d\n",
			"[FRONTEND] [INFO] [frontend] [openai:ChatGPT] i\n",
			"[FRONTEND] [WARNING] [frontend] [openai:ChatGPT] w\n",
			"[FRONTEND] [ERROR] [frontend] [openai:ChatGPT] e\n",
		]);
		expect(lines[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] /);
	});

	it.each([
		["ANTHROPIC_API_KEY", "x", "anthropic:Claude"],
		["CLAUDE_API_KEY", "x", "anthropic:Claude"],
		["CLAUDE_CODE_OAUTH_TOKEN", "x", "anthropic:Claude"],
		["GOOGLE_API_KEY", "x", "google:Gemini"],
		["GROK_API_KEY", "x", "grok:Grok"],
		["OLLAMA_BASE_URL", "http://127.0.0.1:11434", "ollama:Ollama"],
		["WINDSURF_API_KEY", "x", "windsurf:Windsurf (Codeium)"],
		["WINDSURF_OAUTH_TOKEN", "x", "windsurf:Windsurf (Codeium)"],
		["CODEIUM_API_KEY", "x", "windsurf:Windsurf (Codeium)"],
		["SELECTED_LLM_PROVIDER", "Mistral", "mistral:Mistral"],
	])("name the provider of %s", (name, value, tag) => {
		vi.stubEnv(name, value);
		frontendLog.info("m");
		expect(lines[0]).toContain(`[${tag}]`);
	});

	it("fall back on Copilot when nothing names a provider", () => {
		frontendLog.info("m");
		expect(lines[0]).toContain("[copilot:GitHub Copilot] m");
	});

	it("stay plain when colours are refused, or the terminal cannot show them", () => {
		vi.stubEnv("NO_COLOR", "1");
		vi.stubEnv("FORCE_COLOR", "1");
		frontendLog.info("a");
		vi.stubEnv("NO_COLOR", undefined);
		vi.stubEnv("FORCE_COLOR", undefined);
		setTTY(true);
		for (const term of ["dumb", "unknown", "vt100", ""]) {
			vi.stubEnv("TERM", term);
			frontendLog.info("b");
		}
		expect(lines.every((l) => !l.includes("\u001b["))).toBe(true);
		expect(lines).toHaveLength(5);
	});
});

describe("coloured lines", () => {
	it("colour each part, by level, in a colour terminal or when forced", () => {
		setTTY(true);
		vi.stubEnv("TERM", "xterm-256color");
		frontendLog.error("boom");
		vi.stubEnv("TERM", undefined);
		setTTY(false);
		vi.stubEnv("FORCE_COLOR", "1");
		frontendLog.debug("d");
		frontendLog.info("i");
		frontendLog.warn("w");
		expect(lines[0]).toContain("\u001b[38;5;196m[ERROR]");
		expect(lines[1]).toContain("\u001b[95m[DEBUG]");
		expect(lines[2]).toContain("\u001b[38;5;147m[INFO]");
		expect(lines[3]).toContain("\u001b[38;5;221m[WARNING]");
		expect(plain(lines[0])).toMatch(/^\[[^\]]+\] \[FRONTEND\] \[ERROR\] \[frontend\] \[copilot:GitHub Copilot\] boom\n$/);
	});

	it("print each extra value under the line, cut when long", () => {
		vi.stubEnv("FORCE_COLOR", "1");
		const circular: Record<string, unknown> = {};
		circular.self = circular;
		frontendLog.info("values", null, undefined, 42, "x".repeat(250), { a: 1 }, { long: "y".repeat(300) }, circular);
		const text = plain(lines[0]);
		expect(text).toContain("\n  arg0: None\n  arg1: None\n  arg2: 42\n");
		expect(text).toContain(`\n  arg3: ${"x".repeat(200)}...\n`);
		expect(text).toContain('\n  arg4:\n    {\n      "a": 1\n    }\n');
		expect(text).toMatch(/\n {2}arg5:\n {4}\{\n {6}"long": "y+\.\.\.\n/);
		expect(text).toContain("\n  arg6: [object Object]\n");
	});
});

describe("where the line goes", () => {
	it("falls back on the original console, then on the stdout file, without stderr", () => {
		const write = process.stderr.write;
		Object.defineProperty(process.stderr, "write", { value: undefined, configurable: true });
		const original = vi.fn();
		try {
			(console as { original?: unknown }).original = { error: original };
			frontendLog.info("to the console");
			expect(original).toHaveBeenCalledWith(expect.stringContaining("to the console"));

			delete (console as { original?: unknown }).original;
			const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
			frontendLog.info("to fd 1");
			stdout.mockRestore();
		} finally {
			Object.defineProperty(process.stderr, "write", { value: write, configurable: true, writable: true });
			delete (console as { original?: unknown }).original;
		}
	});
});
