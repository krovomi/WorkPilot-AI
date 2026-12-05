/**
 * File explorer and code review files: paths are refused when empty, with a
 * NUL byte, a `..` segment or inside a credential folder; a read stays inside
 * a project and under 1 MB; a save writes one JSON file named by a single
 * path component.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listReviewFiles: vi.fn(),
	readReviewFile: vi.fn(),
	search: vi.fn(async (..._args: unknown[]) => [{ path: "a.ts" }]),
	inProject: (_p: string): string | null => null,
	/** The next directory read or file open throws this instead. */
	fault: null as unknown,
}));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const readdirSync = ((...args: Parameters<typeof fs.readdirSync>) => {
		if (h.fault !== null) throw h.fault;
		return fs.readdirSync(...args);
	}) as typeof fs.readdirSync;
	return { ...fs, default: { ...fs, readdirSync }, readdirSync };
});
vi.mock("node:fs/promises", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs/promises")>();
	const open = (async (...args: Parameters<typeof fs.open>) => {
		if (h.fault !== null) throw h.fault;
		return fs.open(...args);
	}) as typeof fs.open;
	return { ...fs, default: { ...fs, open }, open };
});
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => (id === "p1" ? { path: "/work/shop" } : undefined) },
}));
vi.mock("../../code-review-service", () => ({
	listReviewFiles: h.listReviewFiles,
	readReviewFile: h.readReviewFile,
}));
vi.mock("../path-search", async (importOriginal) => ({
	...(await importOriginal<typeof import("../path-search")>()),
	searchProjectPaths: h.search,
}));
vi.mock("../../security/renderer-path", () => ({ resolveInProject: (p: string) => h.inProject(p) }));

import { IPC_CHANNELS } from "../../../shared/constants";
import { PATH_REFUSED } from "../../security/ipc-path-policy";
import { registerFileHandlers } from "../file-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const root = mkdtempSync(path.join(os.tmpdir(), "file-handlers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

beforeEach(() => {
	h.handlers.clear();
	h.listReviewFiles.mockReset();
	h.readReviewFile.mockReset();
	h.search.mockClear();
	h.fault = null;
	h.inProject = (p) => (p.startsWith(root) ? p : null);
	registerFileHandlers();
});

describe("code review files", () => {
	it("lists and reads the files of a known project", async () => {
		h.listReviewFiles.mockResolvedValue(["a.ts"]);
		h.readReviewFile.mockResolvedValue({ before: "", after: "x" });
		await expect(call(C.CODE_REVIEW_FILES, "p1")).resolves.toEqual({ success: true, data: ["a.ts"] });
		await expect(call(C.CODE_REVIEW_FILE, "p1", "a.ts", "branch")).resolves.toEqual({
			success: true,
			data: { before: "", after: "x" },
		});
		expect(h.listReviewFiles).toHaveBeenCalledWith("/work/shop");
		expect(h.readReviewFile).toHaveBeenCalledWith("/work/shop", "a.ts", "branch");
	});

	it("answers an unknown project or the service's failure", async () => {
		await expect(call(C.CODE_REVIEW_FILES, "nope")).resolves.toEqual({ success: false, error: "Project not found" });
		await expect(call(C.CODE_REVIEW_FILE, "nope", "a", "branch")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		h.listReviewFiles.mockRejectedValue("git gone");
		h.readReviewFile.mockRejectedValue("bad scope");
		await expect(call(C.CODE_REVIEW_FILES, "p1")).resolves.toEqual({ success: false, error: "git gone" });
		await expect(call(C.CODE_REVIEW_FILE, "p1", "a", "x")).resolves.toEqual({ success: false, error: "bad scope" });
	});
});

describe("path checks shared by the explorer", () => {
	it("refuse a path that is empty, not text, has a NUL byte, a .. segment or is a credential folder", async () => {
		const refused: [unknown, string][] = [
			["", "Path must be a non-empty string"],
			[42, "Path must be a non-empty string"],
			[`${root}/a\0b`, "Path contains NUL byte"],
			[`${root}/x/../y`, "Invalid path: contains parent directory references"],
			[`${root}\\..\\y`, "Invalid path: contains parent directory references"],
			[path.join(os.homedir(), ".ssh"), "Access to credential directory denied"],
			[path.join(os.homedir(), ".AWS", "credentials"), "Access to credential directory denied"],
			[path.join(os.homedir(), ".config", "gh", "hosts.yml"), "Access to credential directory denied"],
		];
		for (const [value, error] of refused) {
			for (const channel of [C.FILE_EXPLORER_LIST, C.FILE_EXPLORER_READ, C.FILE_EXPLORER_SEARCH]) {
				await expect(call(channel, value)).resolves.toEqual({ success: false, error });
			}
			await expect(call(C.FILE_EXPLORER_SAVE, value, "a.json", {})).resolves.toEqual({ success: false, error });
		}
	});
});

describe("fileExplorer:list", () => {
	it("lists folders first then files by name, without ignored folders or hidden files other than env ones", async () => {
		const dir = path.join(root, "list");
		mkdirSync(path.join(dir, "src"), { recursive: true });
		mkdirSync(path.join(dir, "node_modules"));
		mkdirSync(path.join(dir, ".github"));
		mkdirSync(path.join(dir, "zz"));
		for (const f of ["b.ts", "A.md", ".env", ".gitignore", ".DS_Store", ".env.local", "0.txt"]) {
			writeFileSync(path.join(dir, f), "");
		}
		const result = (await call(C.FILE_EXPLORER_LIST, dir)) as { data: { name: string; isDirectory: boolean; path: string }[] };
		expect(result.data.map((n) => [n.name, n.isDirectory])).toEqual([
			[".github", true],
			["src", true],
			["zz", true],
			[".env", false],
			[".env.local", false],
			[".gitignore", false],
			["0.txt", false],
			["A.md", false],
			["b.ts", false],
		]);
		expect(result.data[1].path).toBe(path.join(dir, "src"));
	});

	it("answers the failure to read the folder", async () => {
		const missing = path.join(root, "missing");
		const result = (await call(C.FILE_EXPLORER_LIST, missing)) as { success: boolean; error: string };
		expect(result.success).toBe(false);
		expect(result.error).toContain("ENOENT");
		h.fault = "busy";
		await expect(call(C.FILE_EXPLORER_LIST, root)).resolves.toEqual({ success: false, error: "Failed to list directory" });
	});
});

describe("fileExplorer:read", () => {
	it("reads a file inside a project", async () => {
		const file = path.join(root, "read.txt");
		writeFileSync(file, "héllo");
		await expect(call(C.FILE_EXPLORER_READ, file)).resolves.toEqual({ success: true, data: "héllo" });
	});

	it("refuses a file outside the projects, or over 1 MB", async () => {
		h.inProject = () => null;
		await expect(call(C.FILE_EXPLORER_READ, path.join(root, "read.txt"))).resolves.toEqual({
			success: false,
			error: PATH_REFUSED,
		});
		h.inProject = (p) => p;
		const big = path.join(root, "big.bin");
		writeFileSync(big, Buffer.alloc(1024 * 1024 + 1));
		await expect(call(C.FILE_EXPLORER_READ, big)).resolves.toEqual({ success: false, error: "File too large (max 1MB)" });
	});

	it("answers the failure to open the file", async () => {
		const result = (await call(C.FILE_EXPLORER_READ, path.join(root, "nope.txt"))) as { error: string };
		expect(result.error).toContain("ENOENT");
		h.fault = "locked";
		await expect(call(C.FILE_EXPLORER_READ, path.join(root, "read.txt"))).resolves.toEqual({
			success: false,
			error: "Failed to read file",
		});
	});
});

describe("fileExplorer:save", () => {
	it("writes the data as indented JSON in the folder", async () => {
		await expect(call(C.FILE_EXPLORER_SAVE, root, "saved.json", { a: [1] })).resolves.toEqual({
			success: true,
			data: true,
		});
		expect(readFileSync(path.join(root, "saved.json"), "utf-8")).toBe('{\n  "a": [\n    1\n  ]\n}');
	});

	it("refuses a name that is not one path component, or too long", async () => {
		const refused: [unknown, string][] = [
			["", "Filename must be a non-empty string"],
			[null, "Filename must be a non-empty string"],
			["a/b.json", "Filename contains invalid characters"],
			["a\\b.json", "Filename contains invalid characters"],
			["a\0.json", "Filename contains invalid characters"],
			[".", "Filename contains invalid characters"],
			["..", "Filename contains invalid characters"],
			["x..json", "Filename contains invalid characters"],
			[`${"a".repeat(256)}`, "Filename too long"],
		];
		for (const [name, error] of refused) {
			await expect(call(C.FILE_EXPLORER_SAVE, root, name, {})).resolves.toEqual({ success: false, error });
		}
	});

	it("answers the failure to write", async () => {
		const result = (await call(C.FILE_EXPLORER_SAVE, path.join(root, "no", "dir"), "a.json", {})) as {
			error: string;
		};
		expect(result.error).toContain("ENOENT");
		const unserialisable = {
			toJSON() {
				throw "cycle";
			},
		};
		await expect(call(C.FILE_EXPLORER_SAVE, root, "b.json", unserialisable)).resolves.toEqual({
			success: false,
			error: "Failed to save file",
		});
	});
});

describe("fileExplorer:search", () => {
	it("searches the folder for files, or for folders when asked", async () => {
		await expect(call(C.FILE_EXPLORER_SEARCH, root, "a", "directory")).resolves.toEqual({
			success: true,
			data: [{ path: "a.ts" }],
		});
		await call(C.FILE_EXPLORER_SEARCH, root, 3, "weird");
		expect(h.search.mock.calls).toEqual([
			[root, "a", "directory"],
			[root, "", "file"],
		]);
	});

	it("answers the search's failure", async () => {
		h.search.mockRejectedValueOnce(new Error("too deep"));
		await expect(call(C.FILE_EXPLORER_SEARCH, root, "a", "file")).resolves.toEqual({ success: false, error: "too deep" });
		h.search.mockRejectedValueOnce("gone");
		await expect(call(C.FILE_EXPLORER_SEARCH, root, "a", "file")).resolves.toEqual({
			success: false,
			error: "Failed to search files",
		});
	});
});
