/**
 * Finding MSBuild on a simulated machine: the configured path first, then
 * Visual Studio's locator, the known install folders on Windows, and the
 * msbuild, xbuild or dotnet commands on the PATH.
 */

import type * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	machine: "",
	windows: false,
	/** What `which`/`where` answers per command; a missing one is not found. */
	onPath: {} as Record<string, string>,
	vswhere: (_pattern: string): string => "",
	calls: [] as string[],
}));

/** The Windows install folders the finder probes, moved under the simulated machine. */
const INSTALL_ROOT = /^C:\\(?:Program Files|Windows)/;
const onMachine = (p: string) => path.join(h.machine, ...p.replace(/^C:/, "C").split("\\"));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof fs>();
	const existsSync = (p: fs.PathLike) =>
		real.existsSync(typeof p === "string" && INSTALL_ROOT.test(p) ? onMachine(p) : p);
	return { ...real, existsSync, default: { ...real, existsSync } };
});

vi.mock("node:child_process", () => ({
	execFileSync: (command: string, args: string[]) => {
		h.calls.push([command, ...args].join(" "));
		if (command === "where" || command === "which") {
			const found = h.onPath[args[0]];
			if (found === undefined) throw new Error(`${args[0]} not found`);
			return found;
		}
		return h.vswhere(args[args.length - 1]);
	},
}));

vi.mock("../platform", () => ({
	isWindows: () => h.windows,
	isUnix: () => !h.windows,
}));

import {
	buildPowerShellKnownMsBuildArray,
	findCommandInPath,
	findMsBuildInvocation,
	KNOWN_MSBUILD_PATHS,
} from "../dotnet-msbuild";

const VSWHERE = "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe";
const VS2022 = "C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\MSBuild\\Current\\Bin\\MSBuild.exe";
const FRAMEWORK = "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\MSBuild.exe";

let dir: string;

function install(windowsPath: string): void {
	const file = onMachine(windowsPath);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, "");
}

beforeEach(() => {
	dir = realpathSync(mkdtempSync(path.join(tmpdir(), "msbuild-machine-")));
	h.machine = path.join(dir, "machine");
	h.windows = false;
	h.onPath = {};
	h.vswhere = () => "";
	h.calls = [];
	vi.stubEnv("WORKPILOT_MSBUILD_PATH", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("a command on the PATH", () => {
	it("is the first line `which` prints, or `where` on Windows", () => {
		h.onPath.msbuild = "\n/usr/bin/msbuild\n/opt/msbuild\n";
		expect(findCommandInPath("msbuild")).toBe("/usr/bin/msbuild");
		h.windows = true;
		h.onPath.msbuild = "C:\\tools\\msbuild.exe\r\n";
		expect(findCommandInPath("msbuild")).toBe("C:\\tools\\msbuild.exe");
		expect(h.calls).toEqual(["which msbuild", "where msbuild"]);
	});

	it("is not found when the lookup fails or prints nothing", () => {
		expect(findCommandInPath("msbuild")).toBeNull();
		h.onPath.msbuild = "\r\n";
		expect(findCommandInPath("msbuild")).toBeNull();
	});
});

describe("the configured MSBuild", () => {
	it("is a file path, quotes removed, or a command found on the PATH", () => {
		const msbuild = path.join(dir, "MSBuild.exe");
		writeFileSync(msbuild, "");
		h.onPath.xbuild = "/usr/bin/xbuild";
		vi.stubEnv("WORKPILOT_MSBUILD_PATH", ` "${msbuild}" `);
		expect(findMsBuildInvocation()).toEqual({ command: msbuild, argsPrefix: [], label: msbuild, source: "env" });

		vi.stubEnv("WORKPILOT_MSBUILD_PATH", "mono-msbuild");
		h.onPath["mono-msbuild"] = "/opt/mono/bin/msbuild\n";
		expect(findMsBuildInvocation()?.command).toBe("/opt/mono/bin/msbuild");
	});

	it("runs `dotnet msbuild` when it names dotnet, unless dotnet is refused", () => {
		const dotnet = path.join(dir, "dotnet.exe");
		writeFileSync(dotnet, "");
		vi.stubEnv("WORKPILOT_MSBUILD_PATH", dotnet);
		expect(findMsBuildInvocation()).toEqual({
			command: dotnet,
			argsPrefix: ["msbuild"],
			label: `${dotnet} msbuild`,
			source: "dotnet",
		});
		h.onPath.xbuild = "/usr/bin/xbuild";
		expect(findMsBuildInvocation({ allowDotnetMsBuild: false })).toMatchObject({ command: "/usr/bin/xbuild", source: "path-xbuild" });
	});

	it("is skipped when it is blank or found nowhere", () => {
		h.onPath.msbuild = "/usr/bin/msbuild";
		vi.stubEnv("WORKPILOT_MSBUILD_PATH", " '' ");
		expect(findMsBuildInvocation()?.source).toBe("path-msbuild");
		vi.stubEnv("WORKPILOT_MSBUILD_PATH", "missing-msbuild");
		expect(findMsBuildInvocation()?.source).toBe("path-msbuild");
	});
});

describe("on Windows", () => {
	beforeEach(() => {
		h.windows = true;
	});

	it("asks Visual Studio's locator, for the current MSBuild and then any version", () => {
		install(VSWHERE);
		install(VS2022);
		const older = "C:\\Program Files (x86)\\Microsoft Visual Studio\\2017\\BuildTools\\MSBuild\\15.0\\Bin\\MSBuild.exe";
		install(older);
		h.vswhere = (pattern) => (pattern.includes("**") ? `${older}\r\n${VS2022}\r\n` : "");
		expect(findMsBuildInvocation()).toEqual({ command: older, argsPrefix: [], label: older, source: "vswhere" });
		expect(h.calls).toEqual([
			`${VSWHERE} -latest -products * -requires Microsoft.Component.MSBuild -find MSBuild\\Current\\Bin\\MSBuild.exe`,
			`${VSWHERE} -latest -products * -requires Microsoft.Component.MSBuild -find MSBuild\\**\\Bin\\MSBuild.exe`,
		]);

		h.vswhere = () => `${VS2022}\r\n`;
		expect(findMsBuildInvocation()?.command).toBe(VS2022);
	});

	it("falls back on the known install folders when the locator finds nothing usable", () => {
		install(VSWHERE);
		install(FRAMEWORK);
		h.vswhere = () => "C:\\Program Files\\Microsoft Visual Studio\\2022\\Gone\\MSBuild.exe\r\n";
		expect(findMsBuildInvocation()).toEqual({ command: FRAMEWORK, argsPrefix: [], label: FRAMEWORK, source: "known-path" });

		h.vswhere = () => {
			throw new Error("vswhere crashed");
		};
		expect(findMsBuildInvocation()?.source).toBe("known-path");

		install(VS2022);
		expect(findMsBuildInvocation()?.command).toBe(VS2022);
	});

	it("uses the PATH when nothing is installed in the known folders", () => {
		h.onPath.msbuild = "C:\\tools\\msbuild.exe";
		expect(findMsBuildInvocation()).toMatchObject({ command: "C:\\tools\\msbuild.exe", source: "path-msbuild" });
		expect(h.calls).toEqual(["where msbuild"]);
	});
});

describe("elsewhere", () => {
	it("tries msbuild, then xbuild, then dotnet on the PATH, and reports none", () => {
		expect(findMsBuildInvocation()).toBeNull();
		expect(h.calls).toEqual(["which msbuild", "which xbuild", "which dotnet"]);

		h.onPath.dotnet = "/usr/bin/dotnet";
		expect(findMsBuildInvocation()).toEqual({
			command: "/usr/bin/dotnet",
			argsPrefix: ["msbuild"],
			label: "/usr/bin/dotnet msbuild",
			source: "dotnet",
		});
		expect(findMsBuildInvocation({ allowDotnetMsBuild: false })).toBeNull();

		h.onPath.msbuild = "/usr/local/bin/dotnet";
		expect(findMsBuildInvocation({ allowDotnetMsBuild: false })).toBeNull();
		expect(findMsBuildInvocation({ allowDotnetMsBuild: true })?.source).toBe("dotnet");

		h.onPath.xbuild = "/usr/bin/xbuild";
		h.onPath.msbuild = "/usr/bin/msbuild";
		expect(findMsBuildInvocation()?.source).toBe("path-msbuild");
	});
});

it("lists the known install folders as a PowerShell array", () => {
	const array = buildPowerShellKnownMsBuildArray();
	expect(array.split("','")).toHaveLength(KNOWN_MSBUILD_PATHS.length);
	expect(array.startsWith(`'${KNOWN_MSBUILD_PATHS[0]}'`)).toBe(true);
	expect(array.endsWith(`'${FRAMEWORK}'`)).toBe(true);
});
