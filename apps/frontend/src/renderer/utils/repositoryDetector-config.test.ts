/** @vitest-environment jsdom */
/**
 * The forge is read first from the remotes of `.git/config` (Azure DevOps or
 * GitHub, credentials in the URL included), then from main's git check; when
 * neither knows, the project is left alone with a reason.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";
import { autoDetectAndUpdateProject, detectRepositoryProvider } from "./repositoryDetector";

let api: Record<string, ReturnType<typeof vi.fn>>;
const config = (url: string) => ({ success: true, data: `[remote "origin"]\n\turl = ${url}\n` });

beforeEach(() => {
	api = {
		readFile: vi.fn().mockResolvedValue({ success: false }),
		detectRepoProvider: vi.fn().mockResolvedValue({ success: false }),
		checkGitStatus: vi.fn().mockResolvedValue({ success: true, data: { isGitRepo: true } }),
		updateProjectEnv: vi.fn().mockResolvedValue({ success: true }),
	};
	vi.stubGlobal("electronAPI", api);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("detectRepositoryProvider", () => {
	it.each([
		["https://dev.azure.com/org/p/_git/r", "azure_devops"],
		["git@ssh.dev.azure.com:v3/org/p/r", "azure_devops"],
		["https://org.visualstudio.com/p/_git/r", "azure_devops"],
		["git@github.com:o/r.git", "github"],
		["https://github.com/o/r", "github"],
		["https://x-access-token:abc@github.com/o/r", "github"],
		["https://me@dev.azure.com/org/p/_git/r", "azure_devops"],
	])("reads %s from .git/config as %s", async (url, provider) => {
		api.readFile.mockResolvedValue(config(url));
		expect(await detectRepositoryProvider("/p")).toMatchObject({ provider, remoteUrl: url });
		expect(api.readFile).toHaveBeenCalledWith("/p/.git/config");
		expect(api.detectRepoProvider).not.toHaveBeenCalled();
	});

	it("asks main for a remote the file does not name, or when the file cannot be read", async () => {
		api.readFile.mockResolvedValueOnce(config("https://notgithub.com.evil.io/o/r"));
		api.detectRepoProvider.mockResolvedValue({ success: true, data: { provider: "gitlab", remoteUrl: "u" } });
		expect(await detectRepositoryProvider("/p")).toMatchObject({ provider: "gitlab", remoteUrl: "u" });
		api.readFile.mockResolvedValueOnce({ success: true, data: "[core]\n" });
		expect((await detectRepositoryProvider("/p")).provider).toBe("gitlab");
		api.readFile.mockRejectedValueOnce(new Error("EACCES"));
		expect((await detectRepositoryProvider("/p")).provider).toBe("gitlab");
	});

	it("answers unknown when main fails too", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect((await detectRepositoryProvider("/p")).provider).toBe("unknown");
		api.detectRepoProvider.mockRejectedValue(new Error("git missing"));
		expect((await detectRepositoryProvider("/p")).provider).toBe("unknown");
		expect(error).toHaveBeenCalledTimes(1);
	});
});

describe("autoDetectAndUpdateProject", () => {
	const project = { id: "p1", path: "/p" } as Project;

	it("refuses a project without a path, or outside a git repository", async () => {
		expect(await autoDetectAndUpdateProject({ id: "p1" } as Project)).toEqual({ success: false, error: "Project path is missing" });
		api.checkGitStatus.mockResolvedValueOnce({ success: true, data: { isGitRepo: false } });
		expect(await autoDetectAndUpdateProject(project)).toEqual({ success: false, error: "Not a git repository" });
		api.checkGitStatus.mockResolvedValueOnce({ success: false });
		expect((await autoDetectAndUpdateProject(project)).error).toBe("Not a git repository");
	});

	it("returns the detection with the reason a save was refused", async () => {
		api.readFile.mockResolvedValue(config("git@github.com:o/r.git"));
		api.updateProjectEnv.mockResolvedValue({ success: false, error: "read-only" });
		expect(await autoDetectAndUpdateProject(project)).toMatchObject({
			success: false,
			error: "read-only",
			detection: { provider: "github" },
		});
	});

	it("reports a failure as its message, or a plain one", async () => {
		api.checkGitStatus.mockRejectedValueOnce(new Error("ipc closed"));
		expect(await autoDetectAndUpdateProject(project)).toEqual({ success: false, error: "ipc closed" });
		api.checkGitStatus.mockRejectedValueOnce("nope");
		expect(await autoDetectAndUpdateProject(project)).toEqual({ success: false, error: "Unknown error" });
	});
});
