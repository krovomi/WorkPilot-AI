/**
 * @vitest-environment node
 *
 * The PR script's answer, and the one flag that lets a person create a PR
 * the cross review disagrees with (IA2).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

const source = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock("../../../updater/path-resolver", () => ({
	getEffectiveSourcePath: () => source.path,
}));

import {
	buildCreatePRArgs,
	initializePythonEnvForPR,
	isValidGitHubUrl,
	parsePRJsonOutput,
	updateTaskStatusAfterPRCreation,
} from "../worktree-pr-helpers";

const held = {
	success: false,
	error:
		"Cross review by openai / gpt-5.5 disagrees with this change (1 blocking problem(s)):\n- src/Orders.cs:42: DELETE /orders/{id} is missing.",
	cross_review_blocked: true,
};

describe("parsePRJsonOutput", () => {
	it("reads the hold, even when the message quotes code with braces", () => {
		const stdout = `Pushing branch...\n{not json}\n${JSON.stringify(held)}\n`;

		expect(parsePRJsonOutput(stdout)).toEqual({
			success: false,
			prUrl: undefined,
			alreadyExists: undefined,
			error: held.error,
			crossReviewBlocked: true,
		});
	});

	it("still reads an answer that is not on a line of its own", () => {
		const parsed = parsePRJsonOutput(
			'done {"success": true, "pr_url": "https://github.com/a/b/pull/1"}',
		);
		expect(parsed?.prUrl).toBe("https://github.com/a/b/pull/1");
		expect(parsed?.crossReviewBlocked).toBeUndefined();
	});
});

describe("the PR URL and the script's answer", () => {
	it("keeps an https URL only", () => {
		expect(isValidGitHubUrl("https://ghe.example.com/a/b/pull/2")).toBe(true);
		expect(isValidGitHubUrl("http://github.com/a/b/pull/2")).toBe(false);
		expect(isValidGitHubUrl("not a url")).toBe(false);
		expect(parsePRJsonOutput('{"success": true, "prUrl": "javascript:alert(1)", "alreadyExists": true}')).toEqual({
			success: true,
			prUrl: undefined,
			alreadyExists: true,
			error: undefined,
		});
	});

	it("answers null without a readable object", () => {
		expect(parsePRJsonOutput("no json here")).toBeNull();
		expect(parsePRJsonOutput("result: {success: yes}")).toBeNull();
		expect(parsePRJsonOutput('{"pr_url": 7}')).toEqual({
			success: false,
			prUrl: undefined,
			alreadyExists: undefined,
			error: undefined,
		});
	});
});

describe("initializePythonEnvForPR", () => {
	const manager = (ready: boolean, init: { ready: boolean; error?: string } = { ready: true }) =>
		({ isEnvReady: () => ready, initialize: vi.fn(async () => init) }) as never;

	it("is ready at once, or once the environment is initialized from the source", async () => {
		expect(await initializePythonEnvForPR(manager(true))).toBeUndefined();
		source.path = undefined;
		expect(await initializePythonEnvForPR(manager(false))).toBe(
			"Python environment not ready and WorkPilot AI source not found",
		);
		source.path = "/src/backend";
		expect(await initializePythonEnvForPR(manager(false))).toBeUndefined();
		expect(await initializePythonEnvForPR(manager(false, { ready: false, error: "no venv" }))).toBe(
			"Python environment not ready: no venv",
		);
		expect(await initializePythonEnvForPR(manager(false, { ready: false }))).toBe(
			"Python environment not ready: Unknown error",
		);
	});
});

describe("updateTaskStatusAfterPRCreation", () => {
	it("marks the task done with its PR in the main copy and the worktree's, and says what it could not write", async () => {
		const root = mkdtempSync(path.join(tmpdir(), "pr-status-"));
		try {
			const specDir = path.join(root, "main", "specs", "001-x");
			const worktree = path.join(root, "wt");
			const wtSpec = path.join(worktree, ".workpilot", "specs", "001-x");
			for (const dir of [specDir, wtSpec]) {
				mkdirSync(dir, { recursive: true });
				writeFileSync(path.join(dir, "implementation_plan.json"), JSON.stringify({ status: "human_review" }));
				writeFileSync(path.join(dir, "task_metadata.json"), "{}");
			}
			const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
			const url = "https://github.com/a/b/pull/3";

			const both = await updateTaskStatusAfterPRCreation(specDir, worktree, url, ".workpilot", "001-x", () => undefined);

			expect(both).toEqual({ mainProjectStatus: true, mainProjectMetadata: true, worktreeStatus: true, worktreeMetadata: true });
			for (const dir of [specDir, wtSpec]) {
				expect(JSON.parse(readFileSync(path.join(dir, "implementation_plan.json"), "utf-8")).status).toBe("done");
				expect(JSON.parse(readFileSync(path.join(dir, "task_metadata.json"), "utf-8")).prUrl).toBe(url);
			}

			rmSync(path.join(specDir, "implementation_plan.json"));
			const mainOnly = await updateTaskStatusAfterPRCreation(specDir, null, url, ".workpilot", "001-x", () => undefined);
			expect(mainOnly).toMatchObject({ mainProjectStatus: false, worktreeStatus: false, worktreeMetadata: false });
			warn.mockRestore();
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("buildCreatePRArgs", () => {
	const build = (options: Record<string, unknown>) =>
		buildCreatePRArgs("run.py", "004-orders", "/p", options, undefined).args;

	it("passes the override only when the person chose it", () => {
		expect(build({ allowCrossReviewDisagreement: true })).toContain(
			"--pr-ignore-cross-review",
		);
		for (const value of [undefined, false, "true", 1]) {
			expect(build({ allowCrossReviewDisagreement: value })).not.toContain(
				"--pr-ignore-cross-review",
			);
		}
	});
});
