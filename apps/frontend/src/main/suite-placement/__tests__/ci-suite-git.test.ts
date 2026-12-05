// @vitest-environment node
/**
 * The git the CI suite runs by default: the real `git`, in the folder given,
 * answering its standard output.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));

import { defaultGitRun } from "../ci-suite";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("defaultGitRun", () => {
	it("runs git in the folder and answers what it printed", async () => {
		const dir = mkdtempSync(path.join(tmpdir(), "ci-suite-git-"));
		dirs.push(dir);
		await defaultGitRun(dir, ["init", "-q", "-b", "main"], 10_000);
		expect((await defaultGitRun(dir, ["rev-parse", "--is-inside-work-tree"], 10_000)).trim()).toBe("true");
		await expect(defaultGitRun(dir, ["rev-parse", "HEAD"], 10_000)).rejects.toThrow();
	});
});
