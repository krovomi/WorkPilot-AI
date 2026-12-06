/**
 * The live « Changements » list's pure parts: git's NUL-separated outputs
 * parsed into one entry per file, two reads compared, and files grouped
 * under the subtask that wrote them.
 */
import { describe, expect, it } from "vitest";
import type { TaskChangeEntry } from "../../types/task-changes";
import {
	MAX_TASK_CHANGE_FILES,
	changedPaths,
	changesFingerprint,
	groupChangesBySubtask,
	mergeTaskChanges,
	normalizeChangePath,
	parseNameStatusZ,
	parseNumstatZ,
	parsePorcelainZ,
} from "../task-changes";

const entry = (
	path: string,
	extra: Partial<TaskChangeEntry> = {},
): TaskChangeEntry => ({
	path,
	status: "modified",
	additions: 1,
	deletions: 0,
	uncommitted: false,
	...extra,
});

describe("normalizeChangePath", () => {
	it("uses / and drops a leading ./", () => {
		expect(normalizeChangePath(".\\src\\a.cs")).toBe("src/a.cs");
		expect(normalizeChangePath("./b.ts")).toBe("b.ts");
	});
});

describe("parseNumstatZ", () => {
	it("reads plain, renamed and binary records", () => {
		const out =
			"3\t1\tsrc/a.cs\0" +
			"0\t0\t\0old/name.ts\0new/name.ts\0" +
			"-\t-\tlogo.png\0" +
			"garbage\0";
		expect(parseNumstatZ(out)).toEqual([
			{ path: "src/a.cs", additions: 3, deletions: 1, binary: false },
			{
				path: "new/name.ts",
				oldPath: "old/name.ts",
				additions: 0,
				deletions: 0,
				binary: false,
			},
			{ path: "logo.png", additions: 0, deletions: 0, binary: true },
		]);
	});

	it("keeps a path with a tab or a newline whole", () => {
		expect(parseNumstatZ("1\t0\tweird\tname\nx.txt\0")[0].path).toBe(
			"weird\tname\nx.txt",
		);
	});

	it("skips a rename cut short", () => {
		expect(parseNumstatZ("1\t1\t\0only-old\0")).toEqual([]);
	});
});

describe("parseNameStatusZ", () => {
	it("maps each letter to a status", () => {
		const out = "A\0new.ts\0M\0mod.ts\0D\0gone.ts\0R087\0a.ts\0b.ts\0C100\0x\0y\0T\0link\0";
		expect(Object.fromEntries(parseNameStatusZ(out))).toEqual({
			"new.ts": "added",
			"mod.ts": "modified",
			"gone.ts": "deleted",
			"b.ts": "renamed",
			y: "added",
			link: "modified",
		});
	});

	it("ignores a record without its path", () => {
		expect(parseNameStatusZ("M\0").size).toBe(0);
		expect(parseNameStatusZ("R100\0a\0").size).toBe(0);
	});
});

describe("parsePorcelainZ", () => {
	it("splits tracked changes from untracked files and skips rename sources", () => {
		const out = " M src/a.cs\0M  staged.ts\0R  new.ts\0old.ts\0?? tests/new.cs\0!! ignored\0x\0";
		const state = parsePorcelainZ(out);
		expect([...state.changed]).toEqual(["src/a.cs", "staged.ts", "new.ts"]);
		expect(state.untracked).toEqual(["tests/new.cs"]);
	});
});

describe("mergeTaskChanges", () => {
	it("merges counts, statuses, the uncommitted set and untracked files", () => {
		const { files, truncated } = mergeTaskChanges({
			numstat: [
				{ path: "src/b.cs", additions: 2, deletions: 1, binary: false },
				{
					path: "src/r.cs",
					oldPath: "src/q.cs",
					additions: 0,
					deletions: 0,
					binary: false,
				},
				{ path: "img.png", additions: 0, deletions: 0, binary: true },
				{ path: ".workpilot/x.json", additions: 1, deletions: 0, binary: false },
			],
			statuses: new Map([["src/b.cs", "modified"]]),
			porcelain: { changed: new Set(["src/b.cs"]), untracked: ["new.cs", "src/b.cs", "hidden.log"] },
			untracked: new Map([["new.cs", { additions: 4, binary: false }]]),
			isHidden: (p) => p.startsWith(".workpilot/") || p === "hidden.log",
		});
		expect(truncated).toBe(false);
		expect(files).toEqual([
			{ path: "img.png", status: "modified", additions: 0, deletions: 0, binary: true, uncommitted: false },
			{ path: "new.cs", status: "added", additions: 4, deletions: 0, uncommitted: true },
			{ path: "src/b.cs", status: "modified", additions: 2, deletions: 1, uncommitted: true },
			{ path: "src/r.cs", oldPath: "src/q.cs", status: "renamed", additions: 0, deletions: 0, uncommitted: false },
		]);
	});

	it("marks an untracked binary and an uncounted file", () => {
		const { files } = mergeTaskChanges({
			numstat: [],
			statuses: new Map(),
			porcelain: { changed: new Set(), untracked: ["a.bin", "big.txt"] },
			untracked: new Map([["a.bin", { additions: 0, binary: true }]]),
		});
		expect(files).toEqual([
			{ path: "a.bin", status: "added", additions: 0, deletions: 0, binary: true, uncommitted: true },
			{ path: "big.txt", status: "added", additions: 0, deletions: 0, uncommitted: true },
		]);
	});

	it("cuts a flood of files and says so", () => {
		const untracked = Array.from({ length: MAX_TASK_CHANGE_FILES + 5 }, (_, i) => `f${String(i).padStart(5, "0")}`);
		const result = mergeTaskChanges({
			numstat: [],
			statuses: new Map(),
			porcelain: { changed: new Set(), untracked },
			untracked: new Map(),
		});
		expect(result.files).toHaveLength(MAX_TASK_CHANGE_FILES);
		expect(result.truncated).toBe(true);
	});
});

describe("changesFingerprint / changedPaths", () => {
	it("tells two reads apart and names what moved", () => {
		const before = [entry("a"), entry("b"), entry("gone")];
		const after = [entry("a"), entry("b", { additions: 5 }), entry("new")];
		expect(changesFingerprint(before)).not.toBe(changesFingerprint(after));
		expect(changesFingerprint(before)).toBe(changesFingerprint([...before]));
		expect(changedPaths(before, after)).toEqual(["b", "new", "gone"]);
	});
});

describe("groupChangesBySubtask", () => {
	const subtasks = [
		{ id: "s1", status: "completed" as const, files: ["src/a.cs", "src/shared.cs"] },
		{ id: "s2", status: "completed" as const, files: ["src\\shared.cs"] },
		{ id: "s3", status: "in_progress" as const, files: ["tests/predicted.cs"] },
		{ id: "s4", status: "pending" as const, files: [] },
	];

	it("puts each file under the subtask that wrote it", () => {
		const files = [
			entry("src/a.cs"),
			entry("src/shared.cs"),
			entry("tests/new.cs", { uncommitted: true }),
			entry("src/a.cs-not-claimed"),
		];
		const groups = groupChangesBySubtask(files, subtasks);
		expect(groups.map((g) => [g.subtaskId, g.files.map((f) => f.path)])).toEqual([
			["s1", ["src/a.cs", "src/shared.cs"]],
			["s2", ["src/shared.cs"]],
			["s3", ["tests/new.cs", "src/a.cs-not-claimed"]],
			["s4", []],
		]);
	});

	it("also lists an uncommitted edit of a finished subtask's file under the running one", () => {
		const groups = groupChangesBySubtask([entry("src/a.cs", { uncommitted: true })], subtasks);
		expect(groups[0].files).toHaveLength(1);
		expect(groups[2].files).toHaveLength(1);
	});

	it("keeps unclaimed files apart when no subtask runs", () => {
		const done = subtasks.map((s) => ({ ...s, status: "completed" as const }));
		const groups = groupChangesBySubtask([entry("README.md")], done);
		expect(groups.at(-1)).toEqual({ subtaskId: null, files: [entry("README.md")] });
		expect(groupChangesBySubtask([entry("x")], [])).toEqual([
			{ subtaskId: null, files: [entry("x")] },
		]);
	});
});
