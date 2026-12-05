// @vitest-environment node
/** Moving a Claude Code session from one profile's folder to another, on real folders. */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cwdToProjectPath,
	getSessionDirPath,
	getSessionFilePath,
	migrateSession,
} from "../session-utils";

let root: string;
let source: string;
let target: string;
const CWD = "/work/my-app";
const SID = "0b1c2d3e";

function seedSession(withToolResults: boolean): void {
	const dir = path.join(source, "projects", "-work-my-app");
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, `${SID}.jsonl`), '{"role":"user"}\n', "utf-8");
	if (withToolResults) {
		mkdirSync(path.join(dir, SID, "tool-results"), { recursive: true });
		writeFileSync(path.join(dir, SID, "tool-results", "r1.txt"), "out", "utf-8");
	}
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "session-utils-"));
	source = path.join(root, "a");
	target = path.join(root, "b");
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("session paths", () => {
	it("names the project folder the way Claude does, on every OS", () => {
		expect(cwdToProjectPath("/Users/me/app")).toBe("-Users-me-app");
		expect(cwdToProjectPath("C:\\Users\\me\\app")).toBe("-Users-me-app");
	});

	it("expands ~ in the profile folder", () => {
		expect(getSessionFilePath("~/.claude", CWD, SID)).toBe(
			path.join(homedir(), ".claude", "projects", "-work-my-app", `${SID}.jsonl`),
		);
		expect(getSessionDirPath("~/.claude", CWD, SID)).toBe(
			path.join(homedir(), ".claude", "projects", "-work-my-app", SID),
		);
		expect(getSessionDirPath("/cfg", CWD, SID)).toBe(
			path.join("/cfg", "projects", "-work-my-app", SID),
		);
	});
});

describe("migrateSession", () => {
	it("copies the session and its tool results to the other profile", () => {
		seedSession(true);
		const result = migrateSession(source, target, CWD, SID);
		expect(result).toEqual({
			success: true,
			sessionId: SID,
			sourceProfile: source,
			targetProfile: target,
			filesCopied: 2,
		});
		expect(existsSync(getSessionFilePath(target, CWD, SID))).toBe(true);
		const copied = path.join(target, "projects", "-work-my-app", SID, "tool-results", "r1.txt");
		expect(readFileSync(copied, "utf-8")).toBe("out");
	});

	it("copies a session that has no tool results", () => {
		seedSession(false);
		const result = migrateSession(source, target, CWD, SID);
		expect(result.success).toBe(true);
		expect(result.filesCopied).toBe(2);
		expect(existsSync(getSessionDirPath(target, CWD, SID))).toBe(false);
	});

	it("brings the newer content back over an older copy", () => {
		seedSession(false);
		migrateSession(source, target, CWD, SID);
		writeFileSync(getSessionFilePath(source, CWD, SID), '{"role":"user"}\n{"more":1}\n', "utf-8");
		expect(migrateSession(source, target, CWD, SID).success).toBe(true);
		expect(readFileSync(getSessionFilePath(target, CWD, SID), "utf-8")).toContain("more");
	});

	it("fails cleanly when the session does not exist", () => {
		const result = migrateSession(source, target, CWD, SID);
		expect(result.success).toBe(false);
		expect(result.error).toContain("Source session file not found");
		expect(existsSync(getSessionFilePath(target, CWD, SID))).toBe(false);
	});

	it("reports a copy that fails for another reason", () => {
		seedSession(false);
		// A folder where the target file should go: the copy cannot write it.
		mkdirSync(getSessionFilePath(target, CWD, SID), { recursive: true });
		const result = migrateSession(source, target, CWD, SID);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/^Failed to copy session file: /);
	});

	it("keeps the session when the tool results cannot be copied", () => {
		seedSession(true);
		// A file where the target tool-results folder should go.
		mkdirSync(path.join(target, "projects", "-work-my-app"), { recursive: true });
		writeFileSync(getSessionDirPath(target, CWD, SID), "in the way", "utf-8");
		const result = migrateSession(source, target, CWD, SID);
		expect(result.success).toBe(true);
		expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain(
			"Failed to copy session directory",
		);
	});

	it("fails without leaving a partial copy when the target folder cannot be made", () => {
		seedSession(false);
		mkdirSync(target, { recursive: true });
		writeFileSync(path.join(target, "projects"), "a file", "utf-8");
		const result = migrateSession(source, target, CWD, SID);
		expect(result.success).toBe(false);
		expect(result.error).toBeTruthy();
		expect(console.error).toHaveBeenCalled();
	});
});
