import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../platform", () => ({ isWindows: () => false }));
vi.mock("./renderer-path", async () => {
	const actual =
		await vi.importActual<typeof import("./renderer-path")>("./renderer-path");
	return { ...actual, knownProjectRoots: () => [] };
});

import {
	isAcceptableBackendPath,
	isAcceptableToolPath,
	refusedToolPath,
	refusesBackendPath,
	untrustedToolRoots,
} from "./tool-path-policy";

// Execute bits and symlinks: the real platform decides, the module sees Unix.
const { isWindows: onWindows } =
	await vi.importActual<typeof import("../platform")>("../platform");
const describeUnix = onWindows() ? describe.skip : describe;

describeUnix("isAcceptableToolPath", () => {
	let base: string;
	let tools: string;
	let project: string;
	let roots: string[];

	function executable(dir: string, name: string): string {
		const file = path.join(dir, name);
		writeFileSync(file, "#!/bin/sh\n", "utf-8");
		chmodSync(file, 0o755);
		return file;
	}

	beforeAll(() => {
		base = mkdtempSync(path.join(os.tmpdir(), "tool-path-"));
		tools = path.join(base, "opt", "bin");
		project = path.join(base, "project");
		mkdirSync(tools, { recursive: true });
		mkdirSync(path.join(project, ".venv", "bin"), { recursive: true });
		// The temporary folder itself is left out: these files live in it.
		const tmp = realpathSync(os.tmpdir());
		roots = untrustedToolRoots([project]).filter((root) => root !== tmp);
	});

	afterAll(() => rmSync(base, { recursive: true, force: true }));

	it("accepts a bare tool name, looked up on the PATH", () => {
		expect(isAcceptableToolPath("git", "git", roots)).toBe(true);
		expect(isAcceptableToolPath("python", "python3.12", roots)).toBe(true);
		expect(isAcceptableToolPath("claude", " claude ", roots)).toBe(true);
	});

	it("accepts an empty value, which means auto-detection", () => {
		expect(isAcceptableToolPath("git", "", roots)).toBe(true);
	});

	it("refuses a bare name that is another program", () => {
		expect(isAcceptableToolPath("git", "sh", roots)).toBe(false);
		expect(isAcceptableToolPath("python", "bash", roots)).toBe(false);
	});

	it("accepts the absolute path of an executable named like the tool", () => {
		expect(isAcceptableToolPath("git", executable(tools, "git"), roots)).toBe(
			true,
		);
		expect(
			isAcceptableToolPath("python", executable(tools, "python3"), roots),
		).toBe(true);
	});

	it("judges a link by the name it was given, not by its target", () => {
		const target = executable(tools, "cli.js");
		const link = path.join(tools, "claude");
		symlinkSync(target, link);
		expect(isAcceptableToolPath("claude", link, roots)).toBe(true);
	});

	it("refuses a relative path", () => {
		expect(isAcceptableToolPath("git", "./bin/git", roots)).toBe(false);
	});

	it("refuses a file named like another program", () => {
		expect(isAcceptableToolPath("git", executable(tools, "sh"), roots)).toBe(
			false,
		);
	});

	it("refuses a file that does not exist or cannot run", () => {
		expect(isAcceptableToolPath("git", path.join(tools, "nope", "git"), roots)).toBe(false);
		const plain = path.join(base, "plain");
		mkdirSync(plain);
		writeFileSync(path.join(plain, "git"), "", "utf-8");
		expect(isAcceptableToolPath("git", path.join(plain, "git"), roots)).toBe(
			false,
		);
	});

	it("refuses a folder named like the tool", () => {
		const folder = path.join(base, "folders", "git");
		mkdirSync(folder, { recursive: true });
		expect(isAcceptableToolPath("git", folder, roots)).toBe(false);
	});

	it("refuses an executable inside a registered project", () => {
		const venvPython = executable(path.join(project, ".venv", "bin"), "python");
		expect(isAcceptableToolPath("python", venvPython, roots)).toBe(false);
	});

	it("refuses a link outside the project that points into it", () => {
		const inside = executable(project, "git");
		mkdirSync(path.join(base, "opt", "links"), { recursive: true });
		const named = path.join(base, "opt", "links", "git");
		symlinkSync(inside, named);
		expect(isAcceptableToolPath("git", named, roots)).toBe(false);
	});

	it("refuses an executable in the temporary folder", () => {
		const inTmp = executable(base, "glab");
		expect(isAcceptableToolPath("glab", inTmp, untrustedToolRoots([]))).toBe(
			false,
		);
	});
});

describe("refusedToolPath", () => {
	it("keeps a stored value, even one it would refuse today", () => {
		expect(
			refusedToolPath({ gitPath: "./git" }, { gitPath: "./git" }, []),
		).toBeNull();
	});

	it("names the first new value it refuses", () => {
		expect(
			refusedToolPath({ pythonPath: "python3", gitPath: "sh" }, {}, []),
		).toBe("gitPath");
	});

	it("refuses a value that is not a string", () => {
		expect(refusedToolPath({ claudePath: 42 }, {}, [])).toBe("claudePath");
	});

	it("ignores the fields it does not guard and the ones left out", () => {
		expect(
			refusedToolPath(
				{ defaultModel: "/anything" } as Record<string, unknown>,
				{},
				[],
			),
		).toBeNull();
	});
});

describeUnix("isAcceptableBackendPath", () => {
	let base: string;
	let project: string;
	let roots: string[];

	function backend(dir: string): string {
		mkdirSync(path.join(dir, "runners"), { recursive: true });
		writeFileSync(path.join(dir, "runners", "spec_runner.py"), "", "utf-8");
		return dir;
	}

	beforeAll(() => {
		base = mkdtempSync(path.join(os.tmpdir(), "backend-path-"));
		project = path.join(base, "project");
		mkdirSync(project, { recursive: true });
		// The temporary folder itself is left out: these folders live in it.
		const tmp = realpathSync(os.tmpdir());
		roots = untrustedToolRoots([project]).filter((root) => root !== tmp);
	});

	afterAll(() => rmSync(base, { recursive: true, force: true }));

	it("accepts an empty value, which means auto-detection", () => {
		expect(isAcceptableBackendPath("", { roots })).toBe(true);
	});

	it("accepts a backend folder outside every project", () => {
		const dir = backend(path.join(base, "opt", "backend"));
		expect(isAcceptableBackendPath(dir, { roots })).toBe(true);
	});

	it("refuses a relative path, a missing folder, a file", () => {
		expect(isAcceptableBackendPath("apps/backend", { roots })).toBe(false);
		expect(isAcceptableBackendPath(path.join(base, "nope"), { roots })).toBe(
			false,
		);
		const file = path.join(base, "file");
		writeFileSync(file, "", "utf-8");
		expect(isAcceptableBackendPath(file, { roots })).toBe(false);
	});

	it("refuses a folder that is not a backend", () => {
		const dir = path.join(base, "empty");
		mkdirSync(dir);
		expect(isAcceptableBackendPath(dir, { roots })).toBe(false);
	});

	it("refuses a backend whose runner is a link out of it", () => {
		const real = backend(path.join(project, "real"));
		const dir = path.join(base, "linked");
		mkdirSync(path.join(dir, "runners"), { recursive: true });
		symlinkSync(
			path.join(real, "runners", "spec_runner.py"),
			path.join(dir, "runners", "spec_runner.py"),
		);
		expect(isAcceptableBackendPath(dir, { roots })).toBe(false);
	});

	it("refuses a backend inside a registered project, or linked into one", () => {
		const inside = backend(path.join(project, "apps", "backend"));
		expect(isAcceptableBackendPath(inside, { roots })).toBe(false);
		const link = path.join(base, "opt", "link-to-project");
		symlinkSync(inside, link);
		expect(isAcceptableBackendPath(link, { roots })).toBe(false);
	});

	it("accepts the backend the main detects, even inside a project", () => {
		const inside = backend(path.join(project, "dev", "backend"));
		expect(
			isAcceptableBackendPath(inside, { roots, detected: () => inside }),
		).toBe(true);
	});

	it("refuses a backend in the temporary folder", () => {
		const dir = backend(path.join(base, "tmp-backend"));
		expect(
			isAcceptableBackendPath(dir, { roots: untrustedToolRoots([]) }),
		).toBe(false);
	});
});

describe("refusesBackendPath", () => {
	it("keeps a stored value, even one it would refuse today", () => {
		expect(
			refusesBackendPath(
				{ autoBuildPath: "relative" },
				{ autoBuildPath: "relative" },
				{ roots: [] },
			),
		).toBe(false);
	});

	it("ignores an update that leaves the field out", () => {
		expect(refusesBackendPath({}, {}, { roots: [] })).toBe(false);
	});

	it("refuses a new value it cannot accept, or one that is not a string", () => {
		expect(
			refusesBackendPath({ autoBuildPath: "relative" }, {}, { roots: [] }),
		).toBe(true);
		expect(refusesBackendPath({ autoBuildPath: 42 }, {}, { roots: [] })).toBe(
			true,
		);
	});
});
