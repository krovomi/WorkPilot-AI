/**
 * A terminal's name asked of the user's LLM: the Python environment made
 * ready first, the command and folder in the prompt, the answer cut to a short
 * first line, and a rate limit passed on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	ready: true,
	init: { ready: true } as { ready: boolean; error?: string },
	initialized: [] as string[],
	python: "/venv/bin/python" as string | null,
	answer: "npm build" as string | null,
	asked: [] as Record<string, unknown>[],
}));

vi.mock("../python-env-manager", () => ({
	pythonEnvManager: {
		isEnvReady: () => h.ready,
		initialize: async (source: string) => {
			h.initialized.push(source);
			return h.init;
		},
		getPythonPath: () => h.python,
	},
}));

vi.mock("../oneshot-llm", () => ({
	runOneShotLLM: async (options: Record<string, unknown>) => {
		h.asked.push(options);
		return h.answer;
	},
}));

import { TerminalNameGenerator, terminalNameGenerator } from "../terminal-name-generator";

let generator: TerminalNameGenerator;

beforeEach(() => {
	h.ready = true;
	h.init = { ready: true };
	h.initialized = [];
	h.python = "/venv/bin/python";
	h.answer = "npm build";
	h.asked = [];
	generator = new TerminalNameGenerator();
});

describe("a terminal name", () => {
	it("is asked with the command and folder, through the backend's Python", async () => {
		generator.configure("/backend");
		generator.configure();
		expect(await generator.generateName("npm run build", "/home/me/app")).toBe("npm build");
		const [asked] = h.asked;
		expect(asked).toMatchObject({
			pythonPath: "/venv/bin/python",
			autoBuildSourcePath: "/backend",
			timeoutMs: 30000,
			rateLimitSource: "other",
			debugLabel: "TerminalNameGenerator",
		});
		expect(asked.systemPrompt).toMatch(/2-3 words MAX/);
		expect(asked.prompt).toContain("Command or activity:\nnpm run build");
		expect(asked.prompt).toContain("Working directory:\n/home/me/app");
	});

	it("leaves the folder out when unknown, and the interpreter and backend when unset", async () => {
		h.python = null;
		await generator.generateName("git log");
		expect(h.asked[0].prompt).not.toContain("Working directory");
		expect(h.asked[0].pythonPath).toBeUndefined();
		expect(h.asked[0].autoBuildSourcePath).toBeUndefined();
	});

	it("is cut to a short first line without quotes or label", async () => {
		const named = async (answer: string) => {
			h.answer = answer;
			return generator.generateName("x");
		};
		expect(await named('"python tests"\nBecause it runs pytest')).toBe("python tests");
		expect(await named("Terminal: claude dev")).toBe("claude dev");
		expect(await named("name docker logs")).toBe("docker logs");
		expect(await named("a really long name for a terminal window")).toBe("a really long name for a te...");
	});

	it("is nothing when the model gives nothing", async () => {
		h.answer = null;
		expect(await generator.generateName("x")).toBeNull();
		h.answer = "";
		expect(await generator.generateName("x")).toBeNull();
	});
});

describe("the Python environment", () => {
	it("is prepared first when not ready, and no name is asked when that fails", async () => {
		generator.configure("/backend");
		h.ready = false;
		expect(await generator.generateName("x")).toBe("npm build");
		expect(h.initialized).toEqual(["/backend"]);

		h.init = { ready: false, error: "no venv" };
		expect(await generator.generateName("x")).toBeNull();
		expect(h.asked).toHaveLength(1);
	});
});

it("passes a rate limit on to its listeners", async () => {
	const limits: unknown[] = [];
	generator.on("sdk-rate-limit", (info) => limits.push(info));
	await generator.generateName("x");
	(h.asked[0].onRateLimit as (info: unknown) => void)({ profileId: "a" });
	expect(limits).toEqual([{ profileId: "a" }]);
	expect(terminalNameGenerator).toBeInstanceOf(TerminalNameGenerator);
});

it("tells what it does on the console in debug mode", async () => {
	vi.stubEnv("DEBUG", "true");
	vi.resetModules();
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const { TerminalNameGenerator: Debugging } = await import("../terminal-name-generator");
	await new Debugging().generateName("npm test");
	expect(warn).toHaveBeenCalledWith("[TerminalNameGenerator]", "Generated terminal name:", "npm build");
	warn.mockRestore();
	vi.unstubAllEnvs();
});
