/**
 * « Enregistrer » in English, with an image reference that has no staged
 * file, and a card that cannot be taken back after a failed commit.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangelogSaveRequest, ChangelogSaveResult } from "../../../shared/types";

vi.mock("../../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../../generated-review/review-run", () => ({ openReviewRun: () => Promise.reject(new Error("unused")) }));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => [] } }));
vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), isPackaged: false } }));

import { saveChangelogForReview, stagedAsset } from "../changelog-review";

let root: string;
let worktree: string;

const saveIn = (dir: string, request: ChangelogSaveRequest): ChangelogSaveResult => {
	const file = path.join(dir, request.filePath ?? "CHANGELOG.md");
	writeFileSync(file, request.content);
	return { filePath: file, bytesWritten: request.content.length };
};

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "changelog-review-en-")));
	worktree = path.join(root, "worktree");
	mkdirSync(worktree);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("saveChangelogForReview", () => {
	it("writes an English step summary and skips an image that was never staged", async () => {
		const finish = vi.fn(async () => ({ committed: true }));
		const run = { root: worktree, finish, abandon: vi.fn() };
		await saveChangelogForReview(
			root,
			{ projectId: "p1", content: "## 2.0.0\n\n![x](.github/assets/missing.png)", mode: "prepend" },
			saveIn,
			(async () => run) as never,
		);
		expect(finish).toHaveBeenCalledWith({ message: "docs(changelog): add 2.0.0", summary: "Changelog: 2.0.0" });
		expect(existsSync(path.join(worktree, ".github"))).toBe(false);
	});

	it("still reports the commit failure when the card cannot be taken back", async () => {
		const run = {
			root: worktree,
			finish: vi.fn(async () => Promise.reject(new Error("commit failed"))),
			abandon: vi.fn(async () => Promise.reject(new Error("worktree busy"))),
		};
		await expect(
			saveChangelogForReview(
				root,
				{ projectId: "p1", content: "## 2.0.0", mode: "prepend" },
				saveIn,
				(async () => run) as never,
			),
		).rejects.toThrow("commit failed");
		expect(run.abandon).toHaveBeenCalled();
	});
});

describe("stagedAsset", () => {
	it("reads no staged image for a reference that is not text", () => {
		expect(stagedAsset(worktree, 42)).toBeUndefined();
		expect(stagedAsset(worktree, undefined)).toBeUndefined();
	});
});
