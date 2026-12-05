/**
 * Server mode: a project's board as the server sends it. A card's files that
 * are not a record count as none, past 500 cards the rest is left out, a
 * card's worktree files land in the mirror's worktree, two reads at once share
 * one request, and a request that throws is an error, not a crash.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

const h = vi.hoisted(() => ({ authedFetch: vi.fn() }));

vi.mock("../server-connection", () => ({ authedFetch: h.authedFetch }));
vi.mock("../project-store", () => ({
	projectStore: { getMirrorTasks: () => [{ id: "local", specId: "001-login" }] },
}));

import { getRemoteTasks, parseSnapshot, writeMirror } from "../remote-board";

let root: string;
let project: Project;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "remote-board-"));
	project = { id: "p1", name: "Shop", path: root } as Project;
	h.authedFetch.mockReset();
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("the board snapshot", () => {
	it("takes files that are not a record as none, and keeps 500 cards at most", () => {
		const cards: Record<string, unknown> = { "001-login": "not files" };
		for (let i = 2; i <= 520; i++) cards[`${String(i).padStart(3, "0")}-card`] = {};
		const snapshot = parseSnapshot({ cards });
		expect(snapshot?.cards["001-login"]).toEqual({});
		expect(Object.keys(snapshot?.cards ?? {})).toHaveLength(500);
	});

	it("writes a card's worktree files into the mirror's worktree", () => {
		const snapshot = parseSnapshot({
			cards: { "001-login": { "spec.md": "# Login" } },
			worktrees: { "001-login": { "qa_report.md": "All green" }, "002-other": { "spec.md": "dropped" } },
		});
		expect(Object.keys(snapshot?.worktrees ?? {})).toEqual(["001-login"]);
		writeMirror(root, snapshot as NonNullable<typeof snapshot>);
		const tree = path.join(root, ".workpilot", "worktrees", "tasks", "001-login", ".workpilot", "specs", "001-login");
		expect(readFileSync(path.join(tree, "qa_report.md"), "utf-8")).toBe("All green");
		expect(existsSync(path.join(root, ".workpilot", "worktrees", "tasks", "002-other"))).toBe(false);
	});
});

describe("reading a server project's cards", () => {
	it("shares one request between two reads at once", async () => {
		h.authedFetch.mockResolvedValue({ ok: true, data: { cards: { "001-login": {} } } });
		const [a, b] = await Promise.all([getRemoteTasks(project), getRemoteTasks(project)]);
		expect(h.authedFetch).toHaveBeenCalledTimes(1);
		expect(a).toBe(b);
		expect(a).toEqual({ success: true, data: [{ id: "server:p1:001-login", specId: "001-login" }] });
	});

	it("is an error when the answer is not a board, or the request throws", async () => {
		h.authedFetch.mockResolvedValue({ ok: true, data: { cards: "none" } });
		expect(await getRemoteTasks(project)).toEqual({ success: false, error: "Unexpected answer from the server" });
		h.authedFetch.mockRejectedValue(new Error("socket hang up"));
		expect(await getRemoteTasks(project)).toEqual({ success: false, error: "socket hang up" });
		h.authedFetch.mockRejectedValue("offline");
		expect(await getRemoteTasks(project)).toEqual({ success: false, error: "offline" });
	});
});
