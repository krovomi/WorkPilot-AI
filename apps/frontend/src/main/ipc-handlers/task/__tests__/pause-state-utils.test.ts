/**
 * @vitest-environment node
 *
 * The cooperative pause on real spec folders: « Plus tard » only touches a
 * pause that is on, and a resume clears the legacy flag of an older plan too,
 * going on when one plan cannot be written.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ refuse: null as RegExp | null, warn: vi.fn() }));

// The real file system, except a write refused on demand.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
			if (state.refuse?.test(String(args[0]))) throw new Error("read-only");
			return actual.writeFileSync(...args);
		},
	};
});
vi.mock("../../../app-logger", () => ({ appLog: { warn: state.warn } }));

import { clearPauseState, markPauseDeferred } from "../pause-state-utils";

let root = "";
const json = (file: string) => JSON.parse(readFileSync(file, "utf-8"));

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "pause-state-"));
	state.refuse = null;
	state.warn.mockClear();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function specDir(name: string, pause?: object): string {
	const dir = path.join(root, name);
	mkdirSync(dir, { recursive: true });
	if (pause) writeFileSync(path.join(dir, "pause_state.json"), JSON.stringify(pause), "utf-8");
	return dir;
}

describe("markPauseDeferred", () => {
	it("records « Plus tard » on a pause that is on, and nowhere else", () => {
		const paused = specDir("paused", { enabled: true, paused_at: "t", paused_subtask_id: null });
		const lifted = specDir("lifted", { enabled: false, paused_at: null, paused_subtask_id: null });
		const none = specDir("none");

		expect(markPauseDeferred([paused, lifted, none], "2026-12-04T18:00:00Z")).toBe(1);

		expect(json(path.join(paused, "pause_state.json")).deferred_at).toBe("2026-12-04T18:00:00Z");
		expect(json(path.join(lifted, "pause_state.json")).deferred_at).toBeUndefined();
	});
});

describe("clearPauseState", () => {
	it("clears the legacy flag of a plan paused by an older version, and leaves the others", () => {
		const dir = specDir("spec", { enabled: true, paused_at: "t", paused_phase: "coding", paused_subtask_id: "s" });
		const legacy = path.join(dir, "implementation_plan.json");
		writeFileSync(legacy, JSON.stringify({ paused: { enabled: true, at: "t" }, phases: [] }), "utf-8");
		const plain = path.join(specDir("other"), "implementation_plan.json");
		writeFileSync(plain, JSON.stringify({ phases: [] }), "utf-8");

		clearPauseState([dir], [legacy, plain], { provider: "openai" });

		expect(json(legacy).paused).toEqual({ enabled: false, at: "t" });
		expect(json(plain)).toEqual({ phases: [] });
		expect(json(path.join(dir, "pause_state.json"))).toMatchObject({
			enabled: false,
			paused_phase: "coding",
			provider: "openai",
			model: null,
		});
	});

	it("goes on past a plan it cannot write", () => {
		const first = path.join(specDir("a"), "implementation_plan.json");
		const second = path.join(specDir("b"), "implementation_plan.json");
		for (const plan of [first, second]) {
			writeFileSync(plan, JSON.stringify({ paused: { enabled: true } }), "utf-8");
		}
		state.refuse = /[\\/]a[\\/]implementation_plan\.json$/;

		clearPauseState([], [first, second]);

		expect(json(first).paused.enabled).toBe(true);
		expect(json(second).paused.enabled).toBe(false);
		expect(state.warn).toHaveBeenCalledWith(
			`[pause-state] Could not clear legacy pause flag in ${first}:`,
			expect.any(Error),
		);
	});
});
