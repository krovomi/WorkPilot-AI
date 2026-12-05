// @vitest-environment node
/**
 * Each task's captures summary on the task, for the board: read from the
 * newest publication, nothing for a task without a spec, and a task whose
 * captures cannot be read keeps going without them (a warning). Real spec
 * folders; reading one can be made to fail.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const world = vi.hoisted(() => ({ failOn: "" }));
vi.mock("../read-captures", async () => {
	const actual = await vi.importActual<typeof import("../read-captures")>("../read-captures");
	return {
		...actual,
		readCapturesSummary: (dir: string) => {
			if (world.failOn && dir.includes(world.failOn)) throw new Error("disk error");
			return actual.readCapturesSummary(dir);
		},
	};
});

import { attachCaptures, taskHasCaptures } from "../attach";

let root: string;
const project = () => ({ path: root, autoBuildPath: ".workpilot" });

function publication(specId: string): void {
	const dir = path.join(root, ".workpilot", "specs", specId, "captures");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		path.join(dir, "publication.json"),
		JSON.stringify({
			version: 1,
			decision: { needed: true },
			items: [{ key: "home", after: { publishable: false } }],
		}),
	);
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "captures-attach-"));
	world.failOn = "";
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("attachCaptures", () => {
	it("puts the summary on the tasks that have one, and leaves the others as they are", () => {
		publication("001-with");
		const tasks = [
			{ id: "a", specId: "001-with" },
			{ id: "b", specId: "002-without" },
			{ id: "c", specId: "" },
		] as Task[];
		const attached = attachCaptures(project(), tasks, false);
		expect(attached[0].captures?.needed).toBe(true);
		expect(attached[0].captures?.items).toHaveLength(1);
		expect(attached[1]).toBe(tasks[1]);
		expect(attached[2]).toBe(tasks[2]);
	});

	it("keeps a task whose captures cannot be read, with a warning", () => {
		publication("003-broken");
		world.failOn = "003-broken";
		const task = { id: "a", specId: "003-broken" } as Task;
		expect(attachCaptures(project(), [task], true)).toEqual([task]);
		expect(console.warn).toHaveBeenCalledWith("[task-captures] not read:", new Error("disk error"));
	});
});

describe("taskHasCaptures", () => {
	it("says whether the task has screens, and no when they cannot be read", () => {
		publication("001-with");
		expect(taskHasCaptures(project(), "001-with")).toBe(true);
		expect(taskHasCaptures(project(), "404")).toBe(false);
		world.failOn = "001-with";
		expect(taskHasCaptures(project(), "001-with")).toBe(false);
	});
});
