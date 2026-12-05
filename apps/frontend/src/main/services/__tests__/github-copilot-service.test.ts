/**
 * The GitHub Copilot settings as the renderer sees them: a token is set or
 * not, never its value (security.md, S6), and the saved token is written
 * the way every other secret of the app is (secret-storage).
 *
 * The GitHub CLI is stood in for at the child_process boundary, the keyring
 * by a reversible `enc:` prefix.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_SECRET } from "../../../shared/constants";
import { isWindows } from "../../platform";

const world = vi.hoisted(() => ({
	userData: "",
	ghToken: "",
	exec: vi.fn(),
	spawn: vi.fn(),
}));

vi.mock("electron", () => ({ app: { getPath: () => world.userData } }));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	exec: world.exec,
	spawn: world.spawn,
}));
vi.mock("../../secret-storage", () => ({
	encryptSecret: (value: string) =>
		value && !value.startsWith("enc:") ? `enc:${value}` : value,
	decryptSecret: (stored: string) =>
		stored.startsWith("enc:") ? stored.slice(4) : stored,
}));

import { GitHubCopilotService } from "../github-copilot-service";

const SAVED = "ghp_saved0000"; // pragma: allowlist secret
const CLI = "gho_cli0000"; // pragma: allowlist secret

/** `gh` answers: installed, signed in, and `gh auth token` prints `ghToken`. */
function ghAnswers(command: string, _options: unknown, callback: (...a: unknown[]) => void) {
	const out = (stdout: string) => callback(null, { stdout, stderr: "" });
	if (command === "gh --version") return out("gh version 2.60.0\n");
	if (command === "gh auth status") return out("Logged in to github.com as octo\n");
	if (command === "gh auth token") return world.ghToken ? out(`${world.ghToken}\n`) : callback(new Error("no token"));
	return callback(new Error("unexpected"));
}

async function service(): Promise<GitHubCopilotService> {
	const created = new GitHubCopilotService();
	// The constructor loads the file and asks gh without awaiting.
	await vi.waitFor(() => expect(created.getStatus().installed).toBe(true));
	return created;
}

const configFile = () => join(world.userData, "github-copilot-config.json");

beforeEach(() => {
	world.userData = mkdtempSync(join(tmpdir(), "copilot-config-"));
	world.ghToken = CLI;
	world.exec.mockReset();
	world.exec.mockImplementation(ghAnswers);
});

afterEach(() => {
	rmSync(world.userData, { recursive: true, force: true });
});

describe("what the renderer is handed", () => {
	it("reads the gh CLI token as the mask, never its value", async () => {
		const copilot = await service();
		await vi.waitFor(() => expect(copilot.getStatus().token).toBe(MASKED_SECRET));
		expect(JSON.stringify(copilot.getStatus())).not.toContain(CLI);
	});

	it("reads no token at all when gh holds none", async () => {
		world.ghToken = "";
		const copilot = await service();
		expect(copilot.getStatus().token).toBeUndefined();
		expect(copilot.getConfig().token).toBeUndefined();
	});

	it("masks the saved token in the configuration and the status", async () => {
		const copilot = await service();
		await copilot.setToken(SAVED);
		expect(copilot.getConfig()).toEqual({ enabled: true, token: MASKED_SECRET });
		expect(copilot.getStatus().token).toBe(MASKED_SECRET);
	});
});

describe("saving the token", () => {
	it("writes it encrypted, owner-only, and gives it back to the main process only", async () => {
		const copilot = await service();
		await copilot.setToken(SAVED);
		const written = readFileSync(configFile(), "utf-8");
		expect(JSON.parse(written).token).toBe(`enc:${SAVED}`);
		if (!isWindows()) {
			expect(statSync(configFile()).mode & 0o777).toBe(0o600);
		}
		expect(copilot.getEnvironmentVariables()).toEqual({
			GITHUB_TOKEN: SAVED,
			GITHUB_USERNAME: "octo",
		});
	});

	it("keeps the saved token when the mask comes back", async () => {
		const copilot = await service();
		await copilot.setToken(SAVED);
		await copilot.setToken(MASKED_SECRET);
		expect(copilot.getEnvironmentVariables().GITHUB_TOKEN).toBe(SAVED);
	});

	it("refuses the mask when no token was saved, and a token of another shape", async () => {
		const copilot = await service();
		await expect(copilot.setToken(MASKED_SECRET)).rejects.toThrow(/Invalid GitHub token/);
		await expect(copilot.setToken("not-a-token")).rejects.toThrow(/Invalid GitHub token/);
		// The renderer is not trusted (rule S6): a value that is no string is refused too.
		await expect(copilot.setToken(42 as unknown as string)).rejects.toThrow(
			/Invalid GitHub token/,
		);
		expect(copilot.getConfig().token).toBeUndefined();
	});

	it("still reads a token an older version wrote in clear", async () => {
		writeFileSync(configFile(), JSON.stringify({ enabled: true, token: SAVED }), "utf-8");
		const copilot = await service();
		expect(copilot.getConfig().token).toBe(MASKED_SECRET);
		expect(copilot.getEnvironmentVariables().GITHUB_TOKEN).toBe(SAVED);
	});

	it("forgets the token when it is removed", async () => {
		const copilot = await service();
		await copilot.setToken(SAVED);
		await copilot.removeToken();
		expect(copilot.getConfig().token).toBeUndefined();
		expect(copilot.getEnvironmentVariables().GITHUB_TOKEN).toBeUndefined();
	});
});
