/**
 * The .NET Framework build helpers on a simulated machine: the install folders
 * they probe (Program Files, Mono, the dotnet packs) live under a temp folder,
 * `dotnet` answers from a script, and the OS can refuse a link.
 */

import type * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	machine: "",
	windows: false,
	exec: (_command: string, _args: string[]): string => "",
	symlinkFails: false,
	removeLink: null as ((linkPath: string) => void) | null,
	unreadable: new Set<string>(),
	unstatable: new Set<string>(),
}));

/** The absolute install folders the module probes, moved under the simulated machine. */
const INSTALL_ROOT = /^(?:C:\\Program Files|[\\/]usr[\\/]|[\\/]Library[\\/])/;

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof fs>();
	const onMachine = (p: fs.PathLike): fs.PathLike =>
		typeof p === "string" && INSTALL_ROOT.test(p)
			? path.join(h.machine, ...p.replace(/^C:/, "C").split(/[\\/]+/).filter(Boolean))
			: p;
	const mocked = {
		...real,
		existsSync: (p: fs.PathLike) => real.existsSync(onMachine(p)),
		readdirSync: ((p: fs.PathLike, ...rest: unknown[]) => {
			if (h.unreadable.has(String(p))) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
			return (real.readdirSync as (...a: unknown[]) => unknown)(onMachine(p), ...rest);
		}) as typeof real.readdirSync,
		statSync: ((p: fs.PathLike, ...rest: unknown[]) => {
			if (h.unstatable.has(String(p))) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
			return (real.statSync as (...a: unknown[]) => unknown)(p, ...rest);
		}) as typeof real.statSync,
		symlinkSync: ((target: fs.PathLike, link: fs.PathLike, type?: fs.symlink.Type) => {
			if (h.symlinkFails) throw new Error("EPERM: operation not permitted");
			real.symlinkSync(target, link, type);
		}) as typeof real.symlinkSync,
		rmdirSync: ((p: fs.PathLike) => {
			if (h.removeLink) h.removeLink(String(p));
			else real.rmdirSync(p);
		}) as typeof real.rmdirSync,
	};
	return { ...mocked, default: mocked };
});

vi.mock("node:child_process", () => ({
	execFileSync: (command: string, args: string[]) => h.exec(command, args),
}));

vi.mock("./platform", () => ({
	isWindows: () => h.windows,
	isUnix: () => !h.windows,
}));

import {
	createLegacyCompilerBuildArgs,
	createLegacyPackageReferencesTarget,
	createLegacySdkBuildArgs,
	ensureLegacyWorktreeBuildAssets,
	findLegacySdkToolsPath,
	findRoslynCscTool,
	findWorktreeMirrorPath,
	runWithLegacyXmlNamespacePatch,
	runWithShortLegacySolutionPath,
} from "./legacy-dotnet-build";

const LEGACY_MSBUILD = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\MSBuild.exe";
const MODERN_MSBUILD = "C:\\Program Files\\Microsoft Visual Studio\\2022\\MSBuild\\Current\\Bin\\MSBuild.exe";

let dir: string;

function touch(file: string, content = ""): string {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
	return file;
}

/** A file at one of the machine's install paths, as the module spells it. */
const installed = (installPath: string) =>
	touch(path.join(h.machine, ...installPath.replace(/^C:/, "C").split(/[\\/]+/).filter(Boolean)));

beforeEach(() => {
	dir = realpathSync(mkdtempSync(path.join(tmpdir(), "legacy-machine-")));
	h.machine = path.join(dir, "machine");
	h.windows = false;
	h.exec = () => {
		throw new Error("dotnet not installed");
	};
	h.symlinkFails = false;
	h.removeLink = null;
	h.unreadable.clear();
	h.unstatable.clear();
	vi.stubEnv("WORKPILOT_CSC_TOOL_PATH", undefined);
	vi.stubEnv("WORKPILOT_SDK_TOOLS_PATH", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("the main checkout behind a task worktree", () => {
	it("is the same folder under the repository root, for a path deep enough in a task", () => {
		const repo = path.join(dir, "repo");
		const tasks = path.join(repo, ".workpilot", "worktrees", "tasks");
		expect(findWorktreeMirrorPath(path.join(tasks, "001-spec", "src", "Sol"))).toBe(path.join(repo, "src", "Sol"));
		expect(findWorktreeMirrorPath(path.join(tasks, "001-spec"))).toBeNull();
		expect(findWorktreeMirrorPath(path.join(repo, "src"))).toBeNull();
	});

	it("lends its restored packages and referenced files to the worktree", () => {
		h.windows = true;
		const repo = path.join(dir, "repo");
		const mirror = path.join(repo, "src", "Sol");
		mkdirSync(path.join(mirror, "packages"), { recursive: true });
		touch(path.join(mirror, "ReferencedFiles", "Vendor.dll"));
		touch(path.join(mirror, "packages", "a.nupkg"));
		const solution = path.join(repo, ".workpilot", "worktrees", "tasks", "001-spec", "src", "Sol");
		mkdirSync(path.join(solution, "ReferencedFiles"), { recursive: true });

		const messages: string[] = [];
		ensureLegacyWorktreeBuildAssets(solution, (m) => messages.push(m));
		expect(messages).toEqual([`Linked legacy build assets: ${path.join(solution, "packages")} -> ${path.join(mirror, "packages")}`]);
		expect(existsSync(path.join(solution, "packages", "a.nupkg"))).toBe(true);
		expect(existsSync(path.join(solution, "ReferencedFiles", "Vendor.dll"))).toBe(false);

		const missing = path.join(repo, ".workpilot", "worktrees", "tasks", "002-spec", "src", "Sol");
		h.symlinkFails = true;
		ensureLegacyWorktreeBuildAssets(missing, (m) => messages.push(m));
		expect(messages.slice(1)).toEqual([
			`Could not link legacy build assets from ${path.join(mirror, "packages")}: EPERM: operation not permitted`,
			`Could not link legacy build assets from ${path.join(mirror, "ReferencedFiles")}: EPERM: operation not permitted`,
		]);

		ensureLegacyWorktreeBuildAssets(path.join(dir, "elsewhere", ".workpilot", "worktrees", "tasks", "x", "Sol"));
		ensureLegacyWorktreeBuildAssets(path.join(dir, "plain"));
	});
});

describe("project files with an empty XML namespace", () => {
	it("are cleaned while the build runs, and put back afterwards even when it fails", async () => {
		const solution = path.join(dir, "Sol");
		const dirty = '<Project>\n  <ItemGroup xmlns="">\n    <None xmlns="" />\n  </ItemGroup>\n</Project>\n';
		const a = touch(path.join(solution, "A", "A.csproj"), dirty);
		const b = touch(path.join(solution, "B", "B.csproj"), "<Project />\n");
		const built = touch(path.join(solution, "A", "bin", "Copy.csproj"), dirty);
		touch(path.join(solution, "notes.txt"), "x");
		mkdirSync(path.join(solution, "Locked"));
		touch(path.join(solution, "Hidden", "H.csproj"), dirty);
		h.unreadable.add(path.join(solution, "Locked"));
		h.unstatable.add(path.join(solution, "Hidden"));

		const seen = await runWithLegacyXmlNamespacePatch(solution, async () => [
			readFileSync(a, "utf-8"),
			readFileSync(b, "utf-8"),
			readFileSync(built, "utf-8"),
		]);
		expect(seen).toEqual(["<Project>\n  <ItemGroup>\n    <None />\n  </ItemGroup>\n</Project>\n", "<Project />\n", dirty]);
		expect(readFileSync(a, "utf-8")).toBe(dirty);

		await expect(
			runWithLegacyXmlNamespacePatch(solution, async () => {
				throw new Error("msbuild failed");
			}),
		).rejects.toThrow("msbuild failed");
		expect(readFileSync(a, "utf-8")).toBe(dirty);
		expect(readFileSync(path.join(solution, "Hidden", "H.csproj"), "utf-8")).toBe(dirty);
	});
});

describe("the package references target", () => {
	function assets(projectDir: string, body: object): void {
		touch(path.join(projectDir, "obj", "project.assets.json"), JSON.stringify(body));
	}

	const referencePaths = (target: string) =>
		[...(target.match(/WorkPilotLegacyReferencePath"[\s\S]+?<\/Target>/)?.[0] ?? "").matchAll(/<ReferencePath Include="([^"%]+)"/g)].map(
			(m) => m[1],
		);

	it("is not written without restored assets, or when they name no package", () => {
		const project = touch(path.join(dir, "App", "App.csproj"), "<Project />");
		expect(createLegacyPackageReferencesTarget(project)).toBeNull();
		assets(path.dirname(project), { targets: {} });
		expect(createLegacyPackageReferencesTarget(project)).toBeNull();
		assets(path.dirname(project), { project: { restore: { packagesPath: "../packages" } } });
		expect(createLegacyPackageReferencesTarget(project)).toBeNull();
	});

	it("keeps, per assembly, the newest package and then the closest framework", () => {
		const solution = path.join(dir, "Sol");
		const appDir = path.join(solution, "App");
		const project = touch(path.join(appDir, "App.csproj"), "<Project />");
		const packages = path.join(solution, "packages");
		const dll = (id: string, version: string, file: string) => touch(path.join(packages, id, version, ...file.split("/")));
		const compile = (...files: string[]) => ({ compile: Object.fromEntries(files.map((f) => [f, {}])) });

		dll("same", "1.0.0", "lib/netstandard2.0/Same.dll");
		dll("same", "1.0.0", "lib/net472/Same.dll");
		dll("same", "1.0.0", "lib/net45/Same.dll");
		dll("other", "2.0.0", "lib/netcoreapp3.1/Other.dll");
		dll("older", "1.5.0", "lib/net48/Other.dll");
		dll("flat", "1.0.0", "lib/Flat.dll");
		dll("flat", "1.0.0-beta", "lib/net48/Flat.dll");
		dll("portable", "1.0.0", "lib/portable-net45+win8/Portable.dll");
		dll("uap", "1.0.0", "lib/uap10.0/Uap.dll");
		dll("uap", "1.0.0", "ref/net48/Uap.dll");
		dll("ns", "1.0.0", "lib/netstandard1.3/Ns.dll");
		dll("ns", "1.0.0", "lib/netstandard2/Ns.dll");
		dll("ebp.extra", "3.0.0", "lib/net48/sub/Ebp.Extra.dll");
		touch(path.join(packages, "ebp.extra", "3.0.0", "lib", "net48", "readme.txt"));
		touch(path.join(packages, "ebp.hidden", "1.0.0", "lib", "Hidden.dll"));
		mkdirSync(path.join(packages, "ebp.locked", "1.0.0", "lib", "net48"), { recursive: true });
		touch(path.join(packages, "ebp.locked", "1.0.0", "lib", "net48", "Locked.dll"));
		h.unreadable.add(path.join(packages, "ebp.locked", "1.0.0", "lib", "net48"));
		h.unstatable.add(path.join(packages, "ebp.hidden", "1.0.0", "lib", "Hidden.dll"));

		assets(appDir, {
			project: { restore: { packagesPath: "../../packages" } },
			targets: {
				".NETFramework,Version=v4.8": {
					"Same/1.0.0": compile("lib/netstandard2.0/Same.dll", "lib/net472/Same.dll", "lib/net45/Same.dll"),
					"Other/2.0.0": compile("lib/netcoreapp3.1/Other.dll"),
					"Older/1.5.0": compile("lib/net48/Other.dll"),
					"Flat/1.0.0-beta": compile("lib/net48/Flat.dll"),
					"Flat/1.0.0": compile("lib/Flat.dll"),
					"Portable/1.0.0": compile("lib/portable-net45+win8/Portable.dll", "lib/_._"),
					"Uap/1.0.0": compile("ref/net48/Uap.dll", "lib/uap10.0/Uap.dll", "lib/uap10.0/Missing.dll", "lib/uap10.0/notes.xml"),
					"Ns/1.0.0": compile("lib/netstandard1.3/Ns.dll", "lib/netstandard2/Ns.dll"),
					"EBP.Extra/3.0.0": {},
					"EBP.Hidden/1.0.0": {},
					"EBP.Locked/1.0.0": {},
					"EBP.Empty/1.0.0": {},
					NoVersion: compile("lib/net48/None.dll"),
				},
			},
		});
		const locked = path.join(solution, "Tools");
		mkdirSync(locked);
		h.unreadable.add(locked);
		touch(path.join(solution, "Stat.licx"), "x");
		h.unstatable.add(path.join(solution, "Stat.licx"));

		const target = readFileSync(createLegacyPackageReferencesTarget(project, solution) ?? "", "utf-8");
		const p = (...parts: string[]) => path.join(packages, ...parts);
		expect(referencePaths(target)).toEqual(
			[
				p("ebp.extra", "3.0.0", "lib", "net48", "sub", "Ebp.Extra.dll"),
				p("flat", "1.0.0", "lib", "Flat.dll"),
				p("ns", "1.0.0", "lib", "netstandard2", "Ns.dll"),
				p("other", "2.0.0", "lib", "netcoreapp3.1", "Other.dll"),
				p("portable", "1.0.0", "lib", "portable-net45+win8", "Portable.dll"),
				p("same", "1.0.0", "lib", "net472", "Same.dll"),
				p("uap", "1.0.0", "lib", "uap10.0", "Uap.dll"),
			].sort((a, b) => a.localeCompare(b)),
		);
		expect(target).not.toContain("WorkPilotLegacyBuildToolReferencePath");
	});

	it("adds the netstandard facade the machine has, copied to the output unless it is a reference pack", () => {
		const project = touch(path.join(dir, "App", "App.csproj"), "<Project />");
		assets(path.dirname(project), { project: { restore: { packagesPath: path.join(dir, "packages") } }, targets: {} });
		const packs = "/usr/share/dotnet/packs/NETStandard.Library.Ref";
		installed(`${packs}/2.0.3/ref/netstandard2.1/netstandard.dll`);
		installed(`${packs}/2.1.0/ref/netstandard2.1/netstandard.dll`);
		mkdirSync(path.join(h.machine, "usr", "share", "dotnet", "packs", "NETStandard.Library.Ref", "3.0.0"), { recursive: true });

		let target = readFileSync(createLegacyPackageReferencesTarget(project) ?? "", "utf-8");
		expect(referencePaths(target)).toEqual([path.join(packs, "2.1.0", "ref", "netstandard2.1", "netstandard.dll")]);
		expect(target).not.toContain("WorkPilotCopyLegacyRuntimeDependencies");

		installed("/usr/lib/mono/4.8-api/Facades/netstandard.dll");
		target = readFileSync(createLegacyPackageReferencesTarget(project) ?? "", "utf-8");
		expect(referencePaths(target)).toEqual(["/usr/lib/mono/4.8-api/Facades/netstandard.dll"]);
		expect(target).toContain('<_WorkPilotLegacyRuntimeDependency Include="/usr/lib/mono/4.8-api/Facades/netstandard.dll"');

		h.windows = true;
		rmSync(path.join(h.machine, "usr"), { recursive: true });
		const windowsPack = "C:\\Program Files\\dotnet\\packs\\NETStandard.Library.Ref";
		installed(`${windowsPack}\\2.1.0\\ref\\netstandard2.1\\netstandard.dll`);
		target = readFileSync(createLegacyPackageReferencesTarget(project) ?? "", "utf-8");
		expect(referencePaths(target)).toEqual([path.join(windowsPack, "2.1.0", "ref", "netstandard2.1", "netstandard.dll")]);

		const facade = "C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework\\v4.8\\Facades\\netstandard.dll";
		installed(facade);
		target = readFileSync(createLegacyPackageReferencesTarget(project) ?? "", "utf-8");
		expect(referencePaths(target)).toEqual([facade]);
		expect(target).not.toContain("WorkPilotCopyLegacyRuntimeDependencies");
	});
});

describe("the Roslyn compiler for an old MSBuild", () => {
	it("is the folder set in the environment when it holds csc", () => {
		const tools = path.join(dir, "roslyn");
		touch(path.join(tools, "csc"));
		vi.stubEnv("WORKPILOT_CSC_TOOL_PATH", `"${tools}"`);
		expect(findRoslynCscTool()).toEqual({ toolPath: tools, toolExe: "csc" });
		expect(createLegacyCompilerBuildArgs(LEGACY_MSBUILD)).toEqual([`/p:CscToolPath=${tools}`, "/p:CscToolExe=csc"]);
		expect(createLegacyCompilerBuildArgs(MODERN_MSBUILD)).toEqual([]);
	});

	it("is otherwise the newest installed .NET SDK that ships it", () => {
		vi.stubEnv("WORKPILOT_CSC_TOOL_PATH", path.join(dir, "empty"));
		const sdks = path.join(dir, "sdk");
		touch(path.join(sdks, "8.0.100", "Roslyn", "bincore", "csc.exe"));
		mkdirSync(path.join(sdks, "9.0.200", "Roslyn", "bincore"), { recursive: true });
		const calls: string[] = [];
		h.windows = true;
		h.exec = (command, args) => {
			calls.push([command, ...args].join(" "));
			if (command === "where") return `${path.join(dir, "dotnet.exe")}\r\n`;
			return `8.0.100 [${sdks}]\r\n9.0.200 [${sdks}]\r\nnot an sdk line\r\n`;
		};
		expect(findRoslynCscTool()).toEqual({ toolPath: path.join(sdks, "8.0.100", "Roslyn", "bincore"), toolExe: "csc.exe" });
		expect(calls).toEqual(["where dotnet", `${path.join(dir, "dotnet.exe")} --list-sdks`]);
	});

	it("is not found without dotnet, or when no SDK ships it", () => {
		expect(findRoslynCscTool()).toBeNull();
		expect(createLegacyCompilerBuildArgs(LEGACY_MSBUILD)).toEqual([]);

		h.exec = () => "";
		expect(findRoslynCscTool()).toBeNull();

		h.exec = (command) => {
			if (command === "which") return "/opt/dotnet\n";
			throw new Error("dotnet crashed");
		};
		expect(findRoslynCscTool()).toBeNull();

		h.exec = (command) => (command === "which" ? "/opt/dotnet\n" : `8.0.100 [${path.join(dir, "none")}]\n`);
		expect(findRoslynCscTool()).toBeNull();
	});
});

describe("the SDK tools for an old MSBuild", () => {
	it("are the folder set in the environment when it holds al", () => {
		const tools = path.join(dir, "sdk-tools");
		touch(path.join(tools, "al"));
		vi.stubEnv("WORKPILOT_SDK_TOOLS_PATH", ` '${tools}' `);
		expect(findLegacySdkToolsPath(LEGACY_MSBUILD)).toBe(tools);
		expect(createLegacySdkBuildArgs(LEGACY_MSBUILD)).toEqual([`/p:TargetFrameworkSDKToolsDirectory=${tools}`]);
		expect(findLegacySdkToolsPath(MODERN_MSBUILD)).toBeNull();
		expect(createLegacySdkBuildArgs(MODERN_MSBUILD)).toEqual([]);
	});

	it("are otherwise the first Windows SDK that has them, and none elsewhere", () => {
		vi.stubEnv("WORKPILOT_SDK_TOOLS_PATH", path.join(dir, "empty"));
		expect(findLegacySdkToolsPath(LEGACY_MSBUILD)).toBeNull();

		h.windows = true;
		expect(findLegacySdkToolsPath(LEGACY_MSBUILD)).toBeNull();
		const sdk = "C:\\Program Files\\Microsoft SDKs\\Windows\\v10.0A\\bin\\NETFX 4.8 Tools\\x64";
		installed(`${sdk}\\al.exe`);
		expect(findLegacySdkToolsPath(LEGACY_MSBUILD)).toBe(sdk);
	});
});

describe("a short path for the solution", () => {
	function solution() {
		const solutionDir = path.join(dir, "a very long folder name", "Sol");
		const csproj = touch(path.join(solutionDir, "App", "App.csproj"), "<Project />");
		return { solutionDir, csproj };
	}

	it("is not needed off Windows, nor for a project outside the solution", async () => {
		const { solutionDir, csproj } = solution();
		const seen = await runWithShortLegacySolutionPath(csproj, solutionDir, async (context) => context);
		expect(seen).toEqual({ csprojPath: csproj, solutionDir });

		h.windows = true;
		const outside = touch(path.join(dir, "Other", "Other.csproj"));
		expect(await runWithShortLegacySolutionPath(outside, solutionDir, async (context) => context)).toEqual({
			csprojPath: outside,
			solutionDir,
		});
	});

	it("is a link in the temp folder on Windows, removed after the build", async () => {
		h.windows = true;
		const { solutionDir, csproj } = solution();
		const removed: string[] = [];
		const real = await vi.importActual<typeof fs>("node:fs");
		h.removeLink = (linkPath) => {
			removed.push(linkPath);
			real.unlinkSync(linkPath);
		};
		const seen = await runWithShortLegacySolutionPath(csproj, solutionDir, async (context) => ({
			...context,
			content: readFileSync(context.csprojPath, "utf-8"),
		}));
		const link = removed[0];
		expect(path.dirname(link)).toBe(path.join(tmpdir(), "workpilot-msbuild"));
		expect(seen).toEqual({
			csprojPath: path.join(link, "App", "App.csproj"),
			solutionDir: `${link}${path.sep}`,
			content: "<Project />",
		});
		expect(real.existsSync(link)).toBe(false);
	});

	it("falls back on the real path when the link cannot be made, and reports a link it cannot remove", async () => {
		h.windows = true;
		const { solutionDir, csproj } = solution();
		const messages: string[] = [];
		h.symlinkFails = true;
		expect(await runWithShortLegacySolutionPath(csproj, solutionDir, async (c) => c, (m) => messages.push(m))).toEqual({
			csprojPath: csproj,
			solutionDir,
		});
		expect(messages).toEqual([`Could not create short legacy build path for ${solutionDir}: EPERM: operation not permitted`]);

		h.symlinkFails = false;
		const real = await vi.importActual<typeof fs>("node:fs");
		let link = "";
		h.removeLink = (linkPath) => {
			link = linkPath;
			throw new Error("EBUSY: resource busy");
		};
		await runWithShortLegacySolutionPath(csproj, solutionDir, async () => "built", (m) => messages.push(m));
		expect(messages[1]).toBe(`Could not remove short legacy build path ${link}: EBUSY: resource busy`);
		await runWithShortLegacySolutionPath(csproj, solutionDir, async () => "built");
		h.removeLink = null;
		for (const entry of real.readdirSync(path.join(tmpdir(), "workpilot-msbuild"))) {
			const leftover = path.join(tmpdir(), "workpilot-msbuild", entry);
			// Another run may have left a link whose folder is gone: `existsSync` follows the link.
			if (!real.lstatSync(leftover).isSymbolicLink() || !real.existsSync(leftover)) continue;
			if (real.realpathSync(leftover) === realpathSync(solutionDir)) real.unlinkSync(leftover);
		}
	});
});
