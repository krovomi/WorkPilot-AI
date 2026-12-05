// @vitest-environment node
/**
 * Three small helpers on a real disk: an absolute path from any path (never
 * from an empty one), a Node error told from any other value, and every
 * place a spec lives, the project's and each task worktree's.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ensureAbsolutePath } from "../path-helpers";
import { findAllSpecPaths } from "../spec-path-helpers";
import { isNodeError } from "../type-guards";

let project: string;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "spec-paths-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(project, { recursive: true, force: true });
});

describe("ensureAbsolutePath", () => {
	it("keeps an absolute path, resolves a relative one and refuses a blank one", () => {
		expect(ensureAbsolutePath(project)).toBe(project);
		expect(ensureAbsolutePath("x")).toBe(path.resolve("x"));
		expect(() => ensureAbsolutePath("  ")).toThrow("Path cannot be empty");
		expect(() => ensureAbsolutePath("")).toThrow("Path cannot be empty");
	});
});

describe("isNodeError", () => {
	it("is an error that carries a code", () => {
		expect(isNodeError(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(true);
		expect(isNodeError(new Error("plain"))).toBe(false);
		expect(isNodeError({ code: "ENOENT" })).toBe(false);
	});
});

describe("findAllSpecPaths", () => {
	it("finds the spec in the project and in each task worktree, skipping what is not a folder", () => {
		const specs = path.join(".workpilot", "specs");
		mkdirSync(path.join(project, specs, "001-a"), { recursive: true });
		const tasks = path.join(project, ".workpilot", "worktrees", "tasks");
		mkdirSync(path.join(tasks, "001-a", specs, "001-a"), { recursive: true });
		mkdirSync(path.join(tasks, "002-b"), { recursive: true });
		writeFileSync(path.join(tasks, "notes.txt"), "");

		expect(findAllSpecPaths(project, specs, "001-a").sort()).toEqual(
			[path.join(project, specs, "001-a"), path.join(tasks, "001-a", specs, "001-a")].sort(),
		);
	});

	it("refuses an id that could leave the specs folder", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(findAllSpecPaths(project, ".workpilot/specs", "../x", "[test]")).toEqual([]);
		expect(error).toHaveBeenCalledWith("[test] findAllSpecPaths: Invalid taskId rejected: ../x");
	});
});
