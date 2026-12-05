import { describe, expect, it } from "vitest";
import { SOURCE_FILE_ACCEPT, SOURCE_FILE_EXTENSIONS } from "../source-file-types";

describe("source file types of the Code → Visual picker", () => {
	it("lists each extension once, lower case, with its dot", () => {
		expect(new Set(SOURCE_FILE_EXTENSIONS).size).toBe(SOURCE_FILE_EXTENSIONS.length);
		for (const ext of SOURCE_FILE_EXTENSIONS) expect(ext).toMatch(/^\.[a-z0-9]+$/);
	});

	it("covers the stacks WorkPilot supports, beyond JavaScript and Python", () => {
		for (const ext of [".ts", ".py", ".cs", ".java", ".kt", ".go", ".rs", ".php", ".rb", ".swift", ".dart", ".cpp", ".wl"]) {
			expect(SOURCE_FILE_EXTENSIONS).toContain(ext);
		}
	});

	it("is the comma-separated accept attribute of the picker", () => {
		expect(SOURCE_FILE_ACCEPT.split(",")).toEqual([...SOURCE_FILE_EXTENSIONS]);
	});
});
