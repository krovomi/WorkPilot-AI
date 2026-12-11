import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform", () => ({ isWindows: () => true }));

import { noHooksPath, safeGitEnv } from "../safe-git-env";

describe("safeGitEnv on Windows", () => {
	it("points the hooks at the null device, not at a folder of the drive", () => {
		expect(noHooksPath()).toBe("\\\\.\\NUL");
		expect(safeGitEnv({}).GIT_CONFIG_VALUE_0).toBe("\\\\.\\NUL");
	});
});
