// @vitest-environment node
/**
 * The Linux `.credentials.json` fallback keeps the tokens owner-only, also
 * when the file already existed with wider permissions.
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ home: "" }));

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});

vi.mock("../../platform", () => ({
	isMacOS: () => false,
	isLinux: () => true,
	isWindows: () => false,
}));

// No Secret Service on this simulated machine: the file is the store.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (file: string) =>
		path.basename(String(file)) === "secret-tool" ? false : actual.existsSync(file);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

import { clearCredentialCache, updateKeychainCredentials } from "../credential-utils";

const realPlatform = await vi.importActual<typeof import("../../platform")>("../../platform");

const CREDS = {
	accessToken: "sk-ant-oat01-test-2222", // pragma: allowlist secret
	refreshToken: "sk-ant-ort01-test-2222", // pragma: allowlist secret
	expiresAt: 1_900_000_000_000,
};

h.home = mkdtempSync(path.join(tmpdir(), "credential-file-mode-"));

beforeEach(() => {
	rmSync(h.home, { recursive: true, force: true });
	mkdirSync(h.home, { recursive: true });
	clearCredentialCache();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
});

describe.skipIf(realPlatform.isWindows())("Linux credentials file permissions", () => {
	it("tightens an existing world-readable file before writing the new tokens", () => {
		const dir = path.join(h.home, ".claude");
		mkdirSync(dir, { recursive: true });
		const file = path.join(dir, ".credentials.json");
		writeFileSync(file, JSON.stringify({ claudeAiOauth: { scopes: ["user:inference"] } }), "utf-8");
		chmodSync(file, 0o644);

		expect(updateKeychainCredentials(dir, CREDS)).toEqual({ success: true });

		expect(statSync(file).mode & 0o777).toBe(0o600);
		expect(JSON.parse(readFileSync(file, "utf-8")).claudeAiOauth).toMatchObject({
			accessToken: CREDS.accessToken,
			scopes: ["user:inference"],
		});
	});

	it("creates a new file owner-only", () => {
		const dir = path.join(h.home, "fresh");
		expect(updateKeychainCredentials(dir, CREDS)).toEqual({ success: true });
		expect(statSync(path.join(dir, ".credentials.json")).mode & 0o777).toBe(0o600);
	});
});
