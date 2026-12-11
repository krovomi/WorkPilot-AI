/**
 * Every git the main process starts runs with the safe settings of
 * `utils/safe-git-env.ts` (no hook, no file system monitor): its environment
 * comes from `safeGitEnv(…)` or `getIsolatedGitEnv()`, which applies it.
 *
 * The test finds each call that starts a process (`execFile`, `spawn`, their
 * sync and promisified forms) whose program is git (`"git"`,
 * `getToolPath("git")`, or a variable named `git`, `gitPath`…) and refuses it
 * when its options give no such environment, directly, through a variable set
 * from one of them, or through an options object that does.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const MAIN = path.resolve(__dirname, "..");

/** Files whose git calls run outside any repository, with the reason. */
const OUTSIDE_A_REPOSITORY: Readonly<Record<string, string>> = {
	"cli-tool-manager.ts": "`git --version` to find and validate the git executable",
};

const SPAWN = /\b(execFileSync|execFileAsync|execFile|spawnSync|spawn|execute)\s*\(\s*/g;
const GIT_PROGRAM =
	/^(await\s+)?(getToolPath(Async)?\(\s*"git"\s*\)|"git"|git|gitPath|gitExe|gitBin|gitCmd|gitCommand|this\.gitPath|this\.git)\s*[,)]/;
const SAFE_CALL = /\b(safeGitEnv|getIsolatedGitEnv|getIsolatedGitSpawnOptions)\(/;

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			return entry.name === "__tests__" || entry.name === "__mocks__" ? [] : sourceFiles(full);
		}
		return /\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$|\.d\.ts$/.test(entry.name) ? [full] : [];
	});
}

/** Index of the bracket that closes the one at `open`, skipping strings and comments. */
function closing(source: string, open: number): number {
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		const c = source[i];
		if (c === "/" && source[i + 1] === "/") {
			i = source.indexOf("\n", i);
			if (i < 0) return source.length;
		} else if (c === "/" && source[i + 1] === "*") {
			i = source.indexOf("*/", i) + 1;
		} else if (c === '"' || c === "'" || c === "`") {
			for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++;
		} else if ("([{".includes(c)) {
			depth++;
		} else if (")]}".includes(c) && --depth === 0) {
			return i;
		}
	}
	return source.length;
}

/** Names this file sets from a safe environment, or to an object holding one. */
function safeNames(source: string): Set<string> {
	const names = new Set<string>();
	for (const match of source.matchAll(/\b(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*/g)) {
		const start = (match.index ?? 0) + match[0].length;
		const value = source[start] === "{" ? source.slice(start, closing(source, start) + 1) : source.slice(start, source.indexOf("\n", start));
		if (SAFE_CALL.test(value)) names.add(match[1]);
	}
	return names;
}

/** `file:line` of each git call of `source` that starts git without the safe settings. */
function unsafeGitCalls(source: string, file = "file.ts"): string[] {
	const safe = safeNames(source);
	const found: string[] = [];
	for (const match of source.matchAll(SPAWN)) {
		const argsStart = (match.index ?? 0) + match[0].length;
		if (!GIT_PROGRAM.test(source.slice(argsStart))) continue;
		const open = source.indexOf("(", match.index);
		const call = source.slice(open, closing(source, open) + 1);
		const env = /\benv\s*:\s*(\w+)\s*[,}\n]/.exec(call);
		const options = /,\s*(\w+)\s*,?\s*\)$/.exec(call);
		const ok =
			SAFE_CALL.test(call) ||
			(env !== null && safe.has(env[1])) ||
			(options !== null && safe.has(options[1]));
		if (!ok) found.push(`${file}:${source.slice(0, match.index).split("\n").length}`);
	}
	return found;
}

describe("git started by the main process", () => {
	it("recognises a git call without the safe settings", () => {
		expect(unsafeGitCalls('execFileSync(getToolPath("git"), ["status"], { cwd });')).toEqual(["file.ts:1"]);
		expect(unsafeGitCalls('await execFileAsync("git", ["add", "."], { cwd: dir, env: process.env });')).toHaveLength(1);
		expect(unsafeGitCalls("spawnSync(git, args);")).toHaveLength(1);
		expect(unsafeGitCalls('execFileSync("node", ["-v"], { cwd });')).toEqual([]);
	});

	it("accepts each way of giving them", () => {
		expect(unsafeGitCalls('execFileSync(getToolPath("git"), ["status"], { cwd, env: safeGitEnv() });')).toEqual([]);
		expect(unsafeGitCalls("spawn(gitPath, args, { env: getIsolatedGitEnv() });")).toEqual([]);
		expect(unsafeGitCalls("const isolated = getIsolatedGitEnv();\nspawnSync(git, args, { cwd, env: isolated });")).toEqual([]);
		expect(
			unsafeGitCalls('const opts = {\n\tcwd,\n\tenv: safeGitEnv(),\n};\nawait execFileAsync(git, ["log"], opts);'),
		).toEqual([]);
		expect(unsafeGitCalls('const opts = { cwd };\nawait execFileAsync(\n\tgit,\n\t["log"],\n\topts,\n);')).toHaveLength(1);
	});

	it("always gives them", () => {
		const offenders = sourceFiles(MAIN)
			.filter((file) => !(path.relative(MAIN, file).split(path.sep).join("/") in OUTSIDE_A_REPOSITORY))
			.flatMap((file) => unsafeGitCalls(readFileSync(file, "utf-8"), path.relative(MAIN, file)));
		expect(offenders).toEqual([]);
	});

	it("names only files that still start git", () => {
		for (const file of Object.keys(OUTSIDE_A_REPOSITORY)) {
			const source = readFileSync(path.join(MAIN, file), "utf-8");
			expect(unsafeGitCalls(source, file).length, file).toBeGreaterThan(0);
		}
	});
});
