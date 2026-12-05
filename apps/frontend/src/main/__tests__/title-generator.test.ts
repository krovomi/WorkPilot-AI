/**
 * A task title asked of the user's LLM: the description in the prompt, the
 * configured Python only once validated, the answer cut to one capitalised
 * line, and a rate limit passed on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	validated: [] as [string, string][],
	answer: "add a login page" as string | null,
	asked: [] as Record<string, unknown>[],
}));

vi.mock("../python-detector", () => ({
	getValidatedPythonPath: (requested: string, owner: string) => {
		h.validated.push([requested, owner]);
		return requested.startsWith("/tmp") ? "python3" : requested;
	},
}));

vi.mock("../oneshot-llm", () => ({
	runOneShotLLM: async (options: Record<string, unknown>) => {
		h.asked.push(options);
		return h.answer;
	},
}));

import { TitleGenerator, titleGenerator } from "../title-generator";

let generator: TitleGenerator;

beforeEach(() => {
	h.validated = [];
	h.answer = "add a login page";
	h.asked = [];
	generator = new TitleGenerator();
});

describe("a task title", () => {
	it("is asked with the description, through the validated Python and the backend", async () => {
		generator.configure("/tmp/evil/python", "/backend");
		expect(h.validated).toEqual([["/tmp/evil/python", "TitleGenerator"]]);
		generator.configure();
		expect(await generator.generateTitle("Users should sign in with GitHub")).toBe("Add a login page");
		expect(h.asked[0]).toMatchObject({
			pythonPath: "python3",
			autoBuildSourcePath: "/backend",
			timeoutMs: 60000,
			rateLimitSource: "title-generator",
			debugLabel: "TitleGenerator",
		});
		expect(h.asked[0].prompt).toContain("Description:\nUsers should sign in with GitHub\n\nTitle:");
		expect(h.asked[0].systemPrompt).toMatch(/3-7 words/);
	});

	it("leaves the interpreter and backend to the defaults when none is set", async () => {
		await generator.generateTitle("x");
		expect(h.asked[0].pythonPath).toBeUndefined();
		expect(h.asked[0].autoBuildSourcePath).toBeUndefined();
	});

	it("is one capitalised line without quotes or label, at most 100 characters", async () => {
		const titled = async (answer: string) => {
			h.answer = answer;
			return generator.generateTitle("x");
		};
		expect(await titled("'fix the export button'\nIt does nothing on Safari")).toBe("Fix the export button");
		expect(await titled("Title: Cache the board")).toBe("Cache the board");
		expect(await titled("feature: dark mode")).toBe("Dark mode");
		const long = await titled("w".repeat(120));
		expect(long).toBe(`${"W"}${"w".repeat(96)}...`);
		expect(long).toHaveLength(100);
	});

	it("is nothing when the model gives nothing", async () => {
		h.answer = null;
		expect(await generator.generateTitle("x")).toBeNull();
	});
});

it("passes a rate limit on to its listeners", async () => {
	const limits: unknown[] = [];
	generator.on("sdk-rate-limit", (info) => limits.push(info));
	await generator.generateTitle("x");
	(h.asked[0].onRateLimit as (info: unknown) => void)({ profileId: "a" });
	expect(limits).toEqual([{ profileId: "a" }]);
	expect(titleGenerator).toBeInstanceOf(TitleGenerator);
});

it("tells what it does on the console in debug mode", async () => {
	vi.stubEnv("DEBUG", "true");
	vi.resetModules();
	const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	const { TitleGenerator: Debugging } = await import("../title-generator");
	await new Debugging().generateTitle("Users should sign in");
	expect(warn).toHaveBeenCalledWith("[TitleGenerator]", "Generated title:", "Add a login page");
	warn.mockRestore();
	vi.unstubAllEnvs();
});
