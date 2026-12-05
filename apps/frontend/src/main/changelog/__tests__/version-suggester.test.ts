/**
 * The version bump is read from the commits by the active provider's model
 * (`runOneShotLLM`, stood in for here); whatever it fails to give, the plain
 * patch bump stands.
 */
import { describe, expect, it, vi } from "vitest";
import type { GitCommit } from "../../../shared/types";
import type { OneShotLLMOptions } from "../../oneshot-llm";
import { VersionSuggester } from "../version-suggester";

const COMMITS = [
	{ hash: "a1b2c3d", subject: "feat: guest checkout" },
	{ hash: "d4e5f6a", subject: "fix: rounding" },
] as GitCommit[];

function suggesterAnswering(answer: string | null) {
	const complete = vi.fn(async (_options: OneShotLLMOptions) => answer);
	return { suggester: new VersionSuggester("python3", "/backend", false, complete), complete };
}

describe("VersionSuggester", () => {
	it("asks the model about the commits, and bumps as it says", async () => {
		const { suggester, complete } = suggesterAnswering(
			'Here it is:\n{"bumpType": "minor", "reason": "A new feature"}',
		);

		const suggestion = await suggester.suggestVersionBump(COMMITS, "1.4.2");

		expect(suggestion).toEqual({ version: "1.5.0", reason: "A new feature", bumpType: "minor" });
		const options = complete.mock.calls[0][0];
		expect(options.prompt).toContain("Current version: 1.4.2");
		expect(options.prompt).toContain("1. a1b2c3d - feat: guest checkout");
		expect(options).toMatchObject({ autoBuildSourcePath: "/backend", pythonPath: "python3" });
	});

	it.each([
		["major", "2.0.0"],
		["patch", "1.4.3"],
	])("a %s bump gives %s", async (bumpType, version) => {
		const { suggester } = suggesterAnswering(`{"bumpType": "${bumpType}", "reason": ""}`);

		const suggestion = await suggester.suggestVersionBump(COMMITS, "1.4.2");

		expect(suggestion).toEqual({ version, reason: "AI analysis of commits", bumpType });
	});

	it.each([
		["no answer", null],
		["an empty answer", "  "],
		["an answer without the JSON", "Bump it a little."],
	])("falls back to a patch bump on %s", async (_case, answer) => {
		const { suggester } = suggesterAnswering(answer);

		const suggestion = await suggester.suggestVersionBump(COMMITS, "1.4.2");

		expect(suggestion).toEqual({ version: "1.4.3", reason: "Patch version bump (default)", bumpType: "patch" });
	});
});

describe("VersionSuggester debug logs", () => {
	it("traces the question and the parsed answer when debug is on", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const complete = vi.fn(async () => '{"bumpType": "patch", "reason": "fix"}');
		await new VersionSuggester("python3", "/backend", true, complete).suggestVersionBump(COMMITS, "1.0.0");
		expect(warn).toHaveBeenCalledWith("[VersionSuggester]", "suggestVersionBump called", expect.any(Object));
		warn.mockRestore();
	});
});
