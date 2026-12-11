import { beforeEach, describe, expect, it, vi } from "vitest";

const execFileSync = vi.fn((..._args: unknown[]) => "");
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFileSync: (...args: unknown[]) => execFileSync(...args),
}));
vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));

import type { BranchDiffOptions, GitHistoryOptions } from "../../../shared/types";
import { getBranchDiffCommits, getCommits } from "../git-integration";

const HOSTILE = [
	"--output=/tmp/x",
	"-p",
	"a..b",
	"main//x",
	"a b",
	42,
	{ toString: () => "main" },
];

function gitArgs(): string[] {
	expect(execFileSync).toHaveBeenCalledTimes(1);
	return execFileSync.mock.calls[0][1] as string[];
}

beforeEach(() => {
	execFileSync.mockClear();
});

describe("getCommits with tag ranges", () => {
	it.each(HOSTILE)("refuses %p as the start tag without running git", (ref) => {
		const options = { type: "tag-range", fromTag: ref } as unknown as GitHistoryOptions;
		expect(getCommits("/repo", options)).toEqual([]);
		expect(execFileSync).not.toHaveBeenCalled();
	});

	it.each(HOSTILE)(
		"refuses %p as the end tag without running git",
		(ref) => {
			const options = { type: "tag-range", fromTag: "v1.0.0", toTag: ref } as unknown as GitHistoryOptions;
			expect(getCommits("/repo", options)).toEqual([]);
			expect(execFileSync).not.toHaveBeenCalled();
		},
	);

	it.each(HOSTILE)("refuses %p as the version without running git", (ref) => {
		const options = { type: "since-version", fromTag: ref } as unknown as GitHistoryOptions;
		expect(getCommits("/repo", options)).toEqual([]);
		expect(execFileSync).not.toHaveBeenCalled();
	});

	it("ends options before a valid range", () => {
		const options = { type: "tag-range", fromTag: "v1.0.0", toTag: "release/2.0" } as GitHistoryOptions;
		getCommits("/repo", options);
		expect(gitArgs().slice(-2)).toEqual(["--end-of-options", "v1.0.0..release/2.0"]);
	});

	it("ends options before the range up to HEAD", () => {
		getCommits("/repo", { type: "since-version", fromTag: "v1.6.1" } as GitHistoryOptions);
		expect(gitArgs().slice(-2)).toEqual(["--end-of-options", "v1.6.1..HEAD"]);
	});

	it.each([-1, 0, 1.5, "5; ls", Number.NaN])("falls back to 25 commits for count %p", (count) => {
		getCommits("/repo", { type: "recent", count } as unknown as GitHistoryOptions);
		const args = gitArgs();
		expect(args[args.indexOf("-n") + 1]).toBe("25");
	});

	it("keeps a valid count", () => {
		getCommits("/repo", { type: "recent", count: 7 } as GitHistoryOptions);
		const args = gitArgs();
		expect(args[args.indexOf("-n") + 1]).toBe("7");
	});
});

describe("getBranchDiffCommits", () => {
	it.each(HOSTILE)("refuses %p as a branch without running git", (ref) => {
		for (const options of [
			{ baseBranch: ref, compareBranch: "feature/x" },
			{ baseBranch: "develop", compareBranch: ref },
		]) {
			expect(getBranchDiffCommits("/repo", options as unknown as BranchDiffOptions)).toEqual([]);
		}
		expect(execFileSync).not.toHaveBeenCalled();
	});

	it("ends options before a valid range", () => {
		getBranchDiffCommits("/repo", { baseBranch: "develop", compareBranch: "feature/x" });
		expect(gitArgs().slice(-2)).toEqual(["--end-of-options", "develop..feature/x"]);
	});
});
