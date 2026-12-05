// @vitest-environment node
/**
 * What the GitHub Copilot service asks the GitHub CLI: signing in, signing
 * out, the connection test and a refresh. `gh` is stood in for at the
 * child_process boundary; the configuration lives in a temporary folder.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	userData: "",
	installed: true,
	signedIn: true,
	user: '{"login": "octo"}' as string | Error,
	logout: null as Error | null,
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
	encryptSecret: (value: string) => `enc:${value}`,
	decryptSecret: (stored: string) => stored.replace(/^enc:/, ""),
}));

import { GitHubCopilotService } from "../github-copilot-service";

function gh(command: string, _options: unknown, callback: (...a: unknown[]) => void) {
	const out = (stdout: string) => callback(null, { stdout, stderr: "" });
	if (command === "gh --version") {
		return world.installed ? out("gh version 2.60.0\n") : callback(new Error("gh: not found"));
	}
	if (command === "gh auth status") {
		return out(world.signedIn ? "Logged in to github.com as octo\n" : "You are not logged into any GitHub hosts\n");
	}
	if (command === "gh auth token") return callback(new Error("no token"));
	if (command === "gh api user") {
		return world.user instanceof Error ? callback(world.user) : out(world.user);
	}
	if (command === "gh auth logout") {
		if (world.logout) return callback(world.logout);
		world.signedIn = false;
		return out("");
	}
	return callback(new Error(`unexpected ${command}`));
}

async function service(): Promise<GitHubCopilotService> {
	const created = new GitHubCopilotService();
	// The constructor asks gh without awaiting, and says so when it is done.
	await new Promise((resolve) => created.once("status-updated", resolve));
	return created;
}

/** A `gh auth login` process that the test closes or fails. */
function loginProcess(): EventEmitter {
	const child = new EventEmitter();
	world.spawn.mockReturnValueOnce(child);
	return child;
}

beforeEach(() => {
	world.userData = mkdtempSync(join(tmpdir(), "copilot-cli-"));
	world.installed = true;
	world.signedIn = true;
	world.user = '{"login": "octo"}';
	world.logout = null;
	world.exec.mockReset();
	world.exec.mockImplementation(gh);
	world.spawn.mockReset();
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(world.userData, { recursive: true, force: true });
});

describe("signing in with gh", () => {
	it("runs gh auth login in the terminal, then reads the new status", async () => {
		world.signedIn = false;
		const copilot = await service();
		expect(copilot.getStatus().authenticated).toBe(false);
		const child = loginProcess();
		const updated = vi.fn();
		copilot.on("status-updated", updated);

		const done = copilot.authenticate();
		world.signedIn = true;
		child.emit("close", 0);
		await done;

		expect(world.spawn).toHaveBeenCalledWith("gh auth login", { stdio: "inherit", shell: true });
		expect(copilot.getStatus()).toMatchObject({ authenticated: true, username: "octo" });
		expect(updated).toHaveBeenCalledTimes(1);
	});

	it("fails when gh auth login exits with an error", async () => {
		const copilot = await service();
		const child = loginProcess();
		const done = copilot.authenticate();
		child.emit("close", 1);
		await expect(done).rejects.toThrow("GitHub authentication failed");
	});

	it("passes on the error of a process that cannot start", async () => {
		const copilot = await service();
		const child = loginProcess();
		const done = copilot.authenticate();
		child.emit("error", new Error("spawn ENOENT"));
		await expect(done).rejects.toThrow("spawn ENOENT");
	});

	it("passes on a spawn that throws at once", async () => {
		const copilot = await service();
		world.spawn.mockImplementationOnce(() => {
			throw new Error("EAGAIN");
		});
		await expect(copilot.authenticate()).rejects.toThrow("EAGAIN");
	});
});

describe("signing out", () => {
	it("runs gh auth logout and reads the status again", async () => {
		const copilot = await service();
		const updated = vi.fn();
		copilot.on("status-updated", updated);
		await copilot.logout();
		expect(copilot.getStatus().authenticated).toBe(false);
		expect(updated).toHaveBeenCalledTimes(1);
	});

	it("passes on a failed logout", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		world.logout = new Error("not logged in");
		const copilot = await service();
		await expect(copilot.logout()).rejects.toThrow("not logged in");
	});
});

describe("removing the token", () => {
	it("passes on a failure of a listener told about it", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const copilot = await service();
		copilot.on("config-updated", () => {
			throw new Error("listener broke");
		});
		await expect(copilot.removeToken()).rejects.toThrow("listener broke");
		expect(copilot.getConfig()).toEqual({ enabled: false, token: undefined });
	});
});

describe("testing the connection", () => {
	it("names the signed-in user", async () => {
		const copilot = await service();
		expect(await copilot.testConnection()).toEqual({
			success: true,
			message: "GitHub Copilot connection successful",
			details: { username: "octo", authenticated: true, hasToken: false },
		});
	});

	it("says the CLI is missing", async () => {
		world.installed = false;
		const copilot = await service();
		expect(await copilot.testConnection()).toEqual({
			success: false,
			message: "GitHub CLI is not installed",
		});
	});

	it("says the CLI is not signed in", async () => {
		world.signedIn = false;
		const copilot = await service();
		expect(await copilot.testConnection()).toEqual({
			success: false,
			message: 'GitHub CLI is not authenticated. Run "gh auth login"',
		});
	});

	it("passes on the error of gh api user", async () => {
		world.user = new Error("HTTP 401");
		const copilot = await service();
		expect(await copilot.testConnection()).toEqual({ success: false, message: "HTTP 401" });
	});

	it("reads an answer that is not JSON as a failed test", async () => {
		world.user = "<html>";
		const copilot = await service();
		const result = await copilot.testConnection();
		expect(result.success).toBe(false);
		expect(result.message).toMatch(/JSON/);
	});
});

describe("refreshing the status", () => {
	it("asks gh again and tells the listeners", async () => {
		const copilot = await service();
		world.signedIn = false;
		const updated = vi.fn();
		copilot.on("status-updated", updated);
		await copilot.refreshStatus();
		expect(copilot.getStatus().authenticated).toBe(false);
		expect(updated).toHaveBeenCalledTimes(1);
		copilot.cleanup();
		expect(copilot.listenerCount("status-updated")).toBe(0);
	});
});
