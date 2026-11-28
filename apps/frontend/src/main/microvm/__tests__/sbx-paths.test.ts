/**
 * @vitest-environment node
 *
 * Where sbx is looked for (its installers' folders on Windows), the name of a
 * VM on Windows (case does not count there), and how sbx itself is run: an
 * argv without a shell, `--no-input`, no telemetry and none of WorkPilot's
 * credentials; a version that sbx refuses to give is its reason.
 */
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ windows: false, calls: [] as { file: string; args: string[]; options: Record<string, unknown> }[] }));

vi.mock("../../platform", () => ({
	isWindows: () => world.windows,
	findExecutable: vi.fn(() => "/opt/sbx"),
}));
vi.mock("node:child_process", () => ({
	execFile: (
		file: string,
		args: string[],
		options: Record<string, unknown>,
		callback: (error: Error | null, result?: { stdout: string; stderr: string }) => void,
	) => {
		world.calls.push({ file, args, options });
		if (args.includes("version")) callback(Object.assign(new Error("exit 1"), { stderr: "warning\nnot signed in\n" }));
		else callback(null, { stdout: "[]", stderr: "" });
	},
}));

import { findExecutable } from "../../platform";
import { microvmName, microvmStatus, sbxPath } from "../sbx";

afterEach(() => {
	world.windows = false;
	world.calls = [];
	vi.unstubAllEnvs();
});

describe("sbxPath", () => {
	it("looks in the installers' folders on Windows only", () => {
		sbxPath();
		expect(vi.mocked(findExecutable).mock.calls.at(-1)).toEqual(["sbx", []]);
		world.windows = true;
		vi.stubEnv("LOCALAPPDATA", "C:\\Users\\me\\AppData\\Local");
		vi.stubEnv("ProgramFiles", "");
		sbxPath();
		expect(vi.mocked(findExecutable).mock.calls.at(-1)).toEqual([
			"sbx",
			[
				path.join("C:\\Users\\me\\AppData\\Local", "DockerSandboxes", "bin"),
				path.join("C:\\Users\\me\\AppData\\Local", "DockerSandboxes"),
			],
		]);
	});
});

describe("microvmName on Windows", () => {
	it("does not depend on the case of the path", () => {
		const asIs = (worktree: string) => worktree;
		expect(microvmName("C:\\Work\\WT", true, asIs)).toBe(microvmName("c:\\work\\wt", true, asIs));
		expect(microvmName("C:\\Work\\WT", false, asIs)).not.toBe(microvmName("c:\\work\\wt", false, asIs));
	});
});

describe("running sbx", () => {
	it("never prompts, sends no telemetry and says why it is not ready", async () => {
		const status = await microvmStatus(undefined, "/opt/sbx");
		expect(status).toEqual({ installed: true, ready: false, version: null, vms: 0, reason: "not signed in" });
		const [call] = world.calls;
		expect(call.file).toBe("/opt/sbx");
		expect(call.args).toEqual(["--no-input", "version"]);
		expect(call.options).toMatchObject({ windowsHide: true, encoding: "utf8" });
		expect((call.options.env as Record<string, string>).SBX_NO_TELEMETRY).toBe("1");
		expect(call.options).not.toHaveProperty("shell");
	});
});
