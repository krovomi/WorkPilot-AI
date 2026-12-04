// @vitest-environment node
/**
 * The changelog prompts (tasks and git modes) and what the parser reads from
 * a spec, the model's answer and an existing CHANGELOG.md.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChangelogGenerationRequest, GitCommit, TaskSpecContent } from "../../../shared/types";
import { buildChangelogPrompt, buildGitPrompt } from "../formatter";
import { extractChangelog, extractSpecOverview, parseExistingChangelog, parseGitLogOutput } from "../parser";

function request(extra: Partial<ChangelogGenerationRequest> = {}): ChangelogGenerationRequest {
	return {
		projectId: "p1",
		taskIds: [],
		version: "1.2.0",
		date: "2026-12-04",
		format: "keep-a-changelog",
		audience: "technical",
		...extra,
	} as ChangelogGenerationRequest;
}

const commit = (subject: string, author = "ada"): GitCommit =>
	({ hash: "abc1234", fullHash: "abc1234full", subject, author, authorEmail: "a@x", date: "2026-12-01" }) as GitCommit;

describe("buildChangelogPrompt (tasks)", () => {
	it("lists each task with its workflow type and overview", () => {
		const specs = [
			{
				specId: "001-login",
				spec: "# Login\n\n## Overview\nAdd a login page\nwith OAuth.\n\n## Details\nignored",
				implementationPlan: { workflow_type: "feature" },
			},
			{ specId: "002-bare" },
		] as unknown as TaskSpecContent[];
		const prompt = buildChangelogPrompt(request({ customInstructions: "Keep it short" }), specs);
		expect(prompt).toContain("- **001-login**(feature): Add a login page with OAuth.");
		expect(prompt).toContain("- **002-bare**\n");
		expect(prompt).toContain("## [1.2.0] - 2026-12-04");
		expect(prompt).toContain("Note: Keep it short");
		expect(prompt).not.toContain("Emoji Usage:");
		expect(prompt).not.toContain("For GitHub Release format");
	});

	it("asks for a themed title and GitHub emoji headings for a GitHub release", () => {
		const prompt = buildChangelogPrompt(
			request({ format: "github-release", emojiLevel: "little", audience: "user-facing" }),
			[],
		);
		expect(prompt).toContain('The version header MUST be: "## 1.2.0 - [Your Thematic Title]"');
		expect(prompt).toContain('- "### 🛠️ Improvements"');
		expect(prompt).toContain("Do NOT add emojis to individual line items.");
		expect(prompt).toContain("product manager");
	});

	it.each([
		["simple-list", "medium", "# Release v1.2.0 (2026-12-04)", "- 🎉 **Major Feature**"],
		["keep-a-changelog", "high", "## [1.2.0]", "Use diverse, contextually appropriate emojis"],
		["keep-a-changelog", "little", "## [1.2.0]", '"### 🚀 New Features"'],
		["github-release", "medium", "### New Features", "2-3 highlighted items"],
		["github-release", "high", "## Thanks to all contributors", "Every line item should start with a contextual emoji."],
	])("uses the %s template with %s emojis", (format, emojiLevel, template, emoji) => {
		const prompt = buildChangelogPrompt(request({ format, emojiLevel } as never), []);
		expect(prompt).toContain(template);
		expect(prompt).toContain(emoji);
	});

	it("gives no emoji instructions for a level it does not know", () => {
		expect(buildChangelogPrompt(request({ emojiLevel: "loud" } as never), [])).not.toContain("Emoji Usage:");
		expect(
			buildChangelogPrompt(request({ format: "github-release", emojiLevel: "loud" } as never), []),
		).not.toContain("Emoji Usage:");
	});
});

describe("buildGitPrompt", () => {
	it("lists conventional and plain commits with their authors", () => {
		const prompt = buildGitPrompt(request({ audience: "marketing" }), [
			commit("feat(ui): dark mode"),
			commit("fix: crash on start", "bob"),
			commit("Merge branch main"),
		]);
		expect(prompt).toContain("- abc1234 | feat(ui): dark mode | by ada");
		expect(prompt).toContain("- abc1234 | fix: crash on start | by bob");
		expect(prompt).toContain("- abc1234 | Merge branch main | by ada");
		expect(prompt).toContain("Git commits (3 total):");
		expect(prompt).toContain("marketing specialist");
	});

	it.each([
		[{ branchDiff: { baseBranch: "main", compareBranch: "feature/x" } }, 'from branch "feature/x" that are not in "main"'],
		[{ gitHistory: { type: "recent", count: 5 } }, "These are the 1 most recent commits."],
		[{ gitHistory: { type: "since-date", sinceDate: "2026-11-01" } }, "These are commits since 2026-11-01."],
		[{ gitHistory: { type: "tag-range", fromTag: "v1.1.0", toTag: "v1.2.0" } }, 'between tag "v1.1.0" and "v1.2.0"'],
		[{ gitHistory: { type: "tag-range", fromTag: "v1.1.0" } }, 'between tag "v1.1.0" and "HEAD"'],
	])("says where the commits come from (%j)", (source, sentence) => {
		expect(buildGitPrompt(request(source as never), [commit("chore: x")])).toContain(sentence);
	});

	it("asks for the three GitHub release parts, with emojis and custom notes", () => {
		const prompt = buildGitPrompt(
			request({ format: "github-release", emojiLevel: "high", customInstructions: "Mention the CLI" }),
			[commit("feat: x")],
		);
		expect(prompt).toContain('PART 2 - "What\'s Changed" (raw commit list):');
		expect(prompt).toContain("PART 3 - \"Thanks to all contributors\"");
		expect(prompt).toContain("Emoji Usage:");
		expect(prompt).toContain("Note: Mention the CLI");
	});
});

describe("extractSpecOverview", () => {
	it("reads the Overview section, with Windows line endings too", () => {
		expect(extractSpecOverview("# T\r\n\r\n## Overview\r\nLine one\r\n\r\nLine two\r\n## Next\r\nx")).toBe(
			"Line one Line two",
		);
	});

	it("falls back to the first long paragraph, cut at 300 characters", () => {
		const long = "p".repeat(400);
		expect(extractSpecOverview(`# Title\n\nshort\n\n${long}\n\nanother paragraph here`)).toBe("p".repeat(300));
	});

	it("answers empty text for a spec with neither", () => {
		expect(extractSpecOverview("# Title\n\nshort")).toBe("");
	});
});

describe("extractChangelog", () => {
	it.each([
		["I'll analyze the tasks.\n\n## [1.2.0] - 2026\n- x", "## [1.2.0] - 2026\n- x"],
		["Sure!\n## What's New\n- x", "## What's New\n- x"],
		["Hi\n# Release v1.2.0\n- x", "# Release v1.2.0\n- x"],
		["Ok\n# Changelog\n- x", "# Changelog\n- x"],
		["Ok\n## v1.2.0\n- x", "## v1.2.0\n- x"],
		["Here's the changelog: - x", "- x"],
		["  - only items  ", "- only items"],
	])("keeps only the changelog of %j", (answer, changelog) => {
		expect(extractChangelog(answer)).toBe(changelog);
	});
});

describe("parseExistingChangelog", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "changelog-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it.each([
		["## [2.1.0] - 2026-11-01\n## [2.0.0]", "2.1.0"],
		["Released v3.4.5 today", "3.4.5"],
		["Version 0.9.1 notes", "0.9.1"],
		["No version here", undefined],
	])("finds the last version in %j", (content, version) => {
		const file = path.join(dir, "CHANGELOG.md");
		writeFileSync(file, content);
		expect(parseExistingChangelog(file)).toEqual({ exists: true, content, lastVersion: version });
	});

	it("reports a file it cannot read", () => {
		const result = parseExistingChangelog(path.join(dir, "missing.md"));
		expect(result.exists).toBe(true);
		expect(result.error).toMatch(/ENOENT/);
	});
});

describe("parseGitLogOutput", () => {
	it("skips a line that does not hold the six fields", () => {
		expect(
			parseGitLogOutput("abc1234|abc1234full|Fix login|Ann|ann@example.test|2026-11-01T10:00:00Z\r\nmerge note\n\nshort|line"),
		).toEqual([
			{
				hash: "abc1234",
				fullHash: "abc1234full",
				subject: "Fix login",
				author: "Ann",
				authorEmail: "ann@example.test",
				date: "2026-11-01T10:00:00Z",
			},
		]);
	});
});
