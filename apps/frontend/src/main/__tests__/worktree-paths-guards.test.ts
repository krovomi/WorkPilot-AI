/**
 * Where task and terminal worktrees live: the folders built from a project,
 * the legacy `.worktrees/` layout still found, names that would leave the
 * project refused, and a missing project or name answered with nothing.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	findTaskWorktree,
	findTerminalWorktree,
	getTaskWorktreeDir,
	getTaskWorktreePath,
	getTerminalWorktreeDir,
	getTerminalWorktreeMetadataDir,
	getTerminalWorktreeMetadataPath,
	getTerminalWorktreePath,
	isPathWithinBase,
} from "../worktree-paths";

let project: string;

beforeEach(() => {
	project = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "wt-paths-"))), "project");
	mkdirSync(project);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(path.dirname(project), { recursive: true, force: true });
});

describe("the folders of a project", () => {
	it("are built under .workpilot", () => {
		expect(getTaskWorktreeDir(project)).toBe(path.join(project, ".workpilot", "worktrees", "tasks"));
		expect(getTaskWorktreePath(project, "001-a")).toBe(path.join(project, ".workpilot", "worktrees", "tasks", "001-a"));
		expect(getTerminalWorktreeDir(project)).toBe(path.join(project, ".workpilot", "worktrees", "terminal"));
		expect(getTerminalWorktreePath(project, "dev")).toBe(path.join(project, ".workpilot", "worktrees", "terminal", "dev"));
		expect(getTerminalWorktreeMetadataDir(project)).toBe(path.join(project, ".workpilot", "terminal", "metadata"));
		expect(getTerminalWorktreeMetadataPath(project, "dev")).toBe(path.join(project, ".workpilot", "terminal", "metadata", "dev.json"));
	});

	it("are empty for a missing project or name, which is logged", () => {
		const missing = undefined as unknown as string;
		expect(getTaskWorktreeDir(missing)).toBe("");
		expect(getTaskWorktreePath(missing, "001-a")).toBe("");
		expect(getTaskWorktreePath(project, "")).toBe("");
		expect(getTerminalWorktreeDir(42 as unknown as string)).toBe("");
		expect(getTerminalWorktreePath("", "dev")).toBe("");
		expect(getTerminalWorktreePath(project, missing)).toBe("");
		expect(getTerminalWorktreeMetadataDir(missing)).toBe("");
		expect(getTerminalWorktreeMetadataPath(missing, "dev")).toBe("");
		expect(getTerminalWorktreeMetadataPath(project, "")).toBe("");
		expect(findTaskWorktree(missing, "001-a")).toBeNull();
		expect(findTaskWorktree(project, missing)).toBeNull();
		expect(findTerminalWorktree("", "dev")).toBeNull();
		expect(findTerminalWorktree(project, "")).toBeNull();
		expect(console.error).toHaveBeenCalledTimes(13);
	});
});

describe("a task worktree", () => {
	it("is still found in the legacy folder", () => {
		mkdirSync(path.join(project, ".worktrees", "001-a"), { recursive: true });
		expect(findTaskWorktree(project, "001-a")).toBe(path.join(project, ".worktrees", "001-a"));
	});

	it("is refused when its name leaves the project", () => {
		expect(findTaskWorktree(project, "../../../../outside")).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			'[worktree-paths] Path traversal detected: specId "../../../../outside" resolves outside project',
		);
	});

	it("is refused when only the legacy folder would leave the project", () => {
		expect(findTaskWorktree(project, "../../outside")).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			'[worktree-paths] Path traversal detected: specId "../../outside" resolves outside project (legacy)',
		);
	});
});

describe("a terminal worktree", () => {
	it("is found in the new folder, then in the legacy one under its terminal- name", () => {
		expect(findTerminalWorktree(project, "dev")).toBeNull();
		mkdirSync(path.join(project, ".worktrees", "terminal-dev"), { recursive: true });
		expect(findTerminalWorktree(project, "dev")).toBe(path.join(project, ".worktrees", "terminal-dev"));
		mkdirSync(path.join(project, ".workpilot", "worktrees", "terminal", "dev"), { recursive: true });
		expect(findTerminalWorktree(project, "dev")).toBe(path.join(project, ".workpilot", "worktrees", "terminal", "dev"));
	});

	it("is refused when its name leaves the project, in either layout", () => {
		expect(findTerminalWorktree(project, "../../../../outside")).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			'[worktree-paths] Path traversal detected: name "../../../../outside" resolves outside project',
		);
		const sneaky = ["a", "..", "..", "..", "..", "x"].join("/");
		expect(findTerminalWorktree(project, sneaky)).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			`[worktree-paths] Path traversal detected: name "${sneaky}" resolves outside project (legacy)`,
		);
	});
});

it("a path is within its base only below it or at it", () => {
	expect(isPathWithinBase(project, project)).toBe(true);
	expect(isPathWithinBase(path.join(project, "a"), project)).toBe(true);
	expect(isPathWithinBase(`${project}-other`, project)).toBe(false);
});
