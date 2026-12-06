/**
 * Pure helpers of the live « Changements » list: parse git's NUL-separated
 * outputs, merge them into one entry per file, tell two reads apart, and
 * group the files by subtask. Shared by the main process (reading) and the
 * renderer (grouping), with no Node or DOM import.
 */
import type { Subtask } from "../types/task";
import type {
	TaskChangeEntry,
	TaskChangeStatus,
} from "../types/task-changes";

/** Most files a snapshot keeps: an unignored dependency folder must not flood it. */
export const MAX_TASK_CHANGE_FILES = 1000;

/** Repository-relative, "/" separators, no leading "./". */
export function normalizeChangePath(filePath: string): string {
	return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export interface NumstatRecord {
	path: string;
	oldPath?: string;
	additions: number;
	deletions: number;
	binary: boolean;
}

/**
 * `git diff --numstat -z -M`: "adds\tdels\tpath\0", or for a rename
 * "adds\tdels\t\0old\0new\0". A binary file counts "-\t-".
 */
export function parseNumstatZ(output: string): NumstatRecord[] {
	const parts = output.split("\0");
	const records: NumstatRecord[] = [];
	let i = 0;
	while (i < parts.length) {
		const head = parts[i];
		i++;
		if (!head) continue;
		const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
		if (!match) continue;
		const binary = match[1] === "-" && match[2] === "-";
		const additions = binary ? 0 : Number.parseInt(match[1], 10) || 0;
		const deletions = binary ? 0 : Number.parseInt(match[2], 10) || 0;
		if (match[3] === "") {
			const oldPath = parts[i] ?? "";
			const newPath = parts[i + 1] ?? "";
			i += 2;
			if (!newPath) continue;
			records.push({
				path: normalizeChangePath(newPath),
				oldPath: normalizeChangePath(oldPath),
				additions,
				deletions,
				binary,
			});
		} else {
			records.push({
				path: normalizeChangePath(match[3]),
				additions,
				deletions,
				binary,
			});
		}
	}
	return records;
}

/** `git diff --name-status -z -M`: "M\0path\0", "R100\0old\0new\0". Path → status. */
export function parseNameStatusZ(output: string): Map<string, TaskChangeStatus> {
	const parts = output.split("\0");
	const statuses = new Map<string, TaskChangeStatus>();
	let i = 0;
	while (i < parts.length) {
		const code = parts[i];
		i++;
		if (!code) continue;
		const letter = code[0];
		if (letter === "R" || letter === "C") {
			const newPath = parts[i + 1];
			i += 2;
			if (newPath) {
				statuses.set(
					normalizeChangePath(newPath),
					letter === "R" ? "renamed" : "added",
				);
			}
			continue;
		}
		const filePath = parts[i];
		i++;
		if (!filePath) continue;
		statuses.set(
			normalizeChangePath(filePath),
			letter === "A" ? "added" : letter === "D" ? "deleted" : "modified",
		);
	}
	return statuses;
}

export interface PorcelainState {
	/** Tracked paths changed since HEAD (staged or not). */
	changed: Set<string>;
	/** Paths git does not track yet. */
	untracked: string[];
}

/**
 * `git status --porcelain=v1 -z --untracked-files=all`: "XY path\0"; a rename
 * or copy is followed by its source path in a field of its own.
 */
export function parsePorcelainZ(output: string): PorcelainState {
	const parts = output.split("\0");
	const changed = new Set<string>();
	const untracked: string[] = [];
	let i = 0;
	while (i < parts.length) {
		const entry = parts[i];
		i++;
		if (!entry || entry.length < 4) continue;
		const xy = entry.slice(0, 2);
		const filePath = normalizeChangePath(entry.slice(3));
		if (xy === "??") {
			untracked.push(filePath);
			continue;
		}
		if (xy === "!!") continue;
		changed.add(filePath);
		if (xy[0] === "R" || xy[0] === "C") i++; // the source path
	}
	return { changed, untracked };
}

/**
 * One entry per file from the merge-base diff (`numstat` + `name-status`),
 * the uncommitted set and the untracked files, minus hidden paths. Sorted by
 * path so two reads compare line by line.
 */
export function mergeTaskChanges(input: {
	numstat: NumstatRecord[];
	statuses: Map<string, TaskChangeStatus>;
	porcelain: PorcelainState;
	untracked: Map<string, { additions: number; binary: boolean }>;
	isHidden?: (filePath: string) => boolean;
}): { files: TaskChangeEntry[]; truncated: boolean } {
	const hidden = input.isHidden ?? (() => false);
	const byPath = new Map<string, TaskChangeEntry>();
	for (const record of input.numstat) {
		if (hidden(record.path)) continue;
		const entry: TaskChangeEntry = {
			path: record.path,
			status:
				input.statuses.get(record.path) ??
				(record.oldPath ? "renamed" : "modified"),
			additions: record.additions,
			deletions: record.deletions,
			uncommitted: input.porcelain.changed.has(record.path),
		};
		if (record.oldPath) entry.oldPath = record.oldPath;
		if (record.binary) entry.binary = true;
		byPath.set(record.path, entry);
	}
	for (const filePath of input.porcelain.untracked) {
		if (byPath.has(filePath) || hidden(filePath)) continue;
		const counted = input.untracked.get(filePath);
		const entry: TaskChangeEntry = {
			path: filePath,
			status: "added",
			additions: counted?.additions ?? 0,
			deletions: 0,
			uncommitted: true,
		};
		if (counted?.binary) entry.binary = true;
		byPath.set(filePath, entry);
	}
	const files = [...byPath.values()].sort((a, b) =>
		a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
	);
	return {
		files: files.slice(0, MAX_TASK_CHANGE_FILES),
		truncated: files.length > MAX_TASK_CHANGE_FILES,
	};
}

function entryKey(entry: TaskChangeEntry): string {
	return `${entry.path}|${entry.status}|${entry.additions}|${entry.deletions}|${entry.uncommitted ? 1 : 0}`;
}

/** Equal for two reads with the same files, statuses and counts. */
export function changesFingerprint(files: TaskChangeEntry[]): string {
	return files.map(entryKey).join("\n");
}

/** Paths whose entry differs between two reads (added, changed or gone). */
export function changedPaths(
	before: TaskChangeEntry[],
	after: TaskChangeEntry[],
): string[] {
	const previous = new Map(before.map((e) => [e.path, entryKey(e)]));
	const paths: string[] = [];
	for (const entry of after) {
		if (previous.get(entry.path) !== entryKey(entry)) paths.push(entry.path);
		previous.delete(entry.path);
	}
	return [...paths, ...previous.keys()];
}

export interface SubtaskChangeGroup {
	/** The subtask's id; null for files no subtask claims. */
	subtaskId: string | null;
	files: TaskChangeEntry[];
}

/**
 * The files under the subtask that wrote them. A completed subtask claims
 * the files it recorded (`files`, from its commits); what is not committed,
 * or claimed by none, goes to the subtask in progress; the rest to a group
 * of its own (subtaskId null). A file two subtasks touched is listed under
 * both. Every subtask gets a group, in plan order, even an empty one.
 */
export function groupChangesBySubtask(
	files: TaskChangeEntry[],
	subtasks: Pick<Subtask, "id" | "status" | "files">[],
): SubtaskChangeGroup[] {
	const groups: SubtaskChangeGroup[] = subtasks.map((s) => ({
		subtaskId: s.id,
		files: [],
	}));
	const running = subtasks.findIndex((s) => s.status === "in_progress");
	const orphans: TaskChangeEntry[] = [];
	for (const file of files) {
		let claimed = false;
		subtasks.forEach((subtask, index) => {
			if (subtask.status !== "completed") return;
			const recorded = (subtask.files ?? []).map(normalizeChangePath);
			if (recorded.includes(file.path)) {
				groups[index].files.push(file);
				claimed = true;
			}
		});
		const live = running >= 0 && (file.uncommitted || !claimed);
		if (live && !groups[running].files.includes(file)) {
			groups[running].files.push(file);
			claimed = true;
		}
		if (!claimed) orphans.push(file);
	}
	if (orphans.length > 0) groups.push({ subtaskId: null, files: orphans });
	return groups;
}
