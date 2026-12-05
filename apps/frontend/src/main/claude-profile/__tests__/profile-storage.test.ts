// @vitest-environment node
/**
 * profiles.json on disk: loading old versions, dropping cached tokens,
 * moving profiles off the shared ~/.claude, and saving owner-only.
 */
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const p = await import("node:path");
	return { home: fs.mkdtempSync(p.join(os.tmpdir(), "profile-storage-home-")) };
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});

import { isWindows } from "../../platform";
import {
	DEFAULT_AUTO_SWITCH_SETTINGS,
	loadProfileStore,
	loadProfileStoreAsync,
	type ProfileStoreData,
	STORE_VERSION,
	saveProfileStore,
} from "../profile-storage";

const store = () => path.join(h.home, "profiles.json");
const profilesDir = () => path.join(h.home, ".claude-profiles");

function writeStore(data: unknown): void {
	writeFileSync(store(), typeof data === "string" ? data : JSON.stringify(data), "utf-8");
}

function rawProfile(overrides: Record<string, unknown> = {}) {
	return {
		id: "work",
		name: "Work Account",
		isDefault: false,
		createdAt: "2026-11-01T10:00:00.000Z",
		configDir: path.join(h.home, ".claude-profiles", "work"),
		...overrides,
	};
}

beforeEach(() => {
	rmSync(profilesDir(), { recursive: true, force: true });
	rmSync(store(), { force: true });
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
});

describe("loading", () => {
	it("returns null for a missing, broken or unknown-version file", async () => {
		expect(loadProfileStore(store())).toBeNull();
		expect(await loadProfileStoreAsync(store())).toBeNull();
		expect(console.error).not.toHaveBeenCalled();

		writeStore("{not json");
		expect(loadProfileStore(store())).toBeNull();
		expect(await loadProfileStoreAsync(store())).toBeNull();
		expect(console.error).toHaveBeenCalledTimes(2);

		writeStore({ version: 2, profiles: [] });
		expect(loadProfileStore(store())).toBeNull();
	});

	it("upgrades a v1 file with default auto-switch settings", () => {
		writeStore({ version: 1, profiles: [rawProfile()], activeProfileId: "work" });
		const data = loadProfileStore(store());
		expect(data?.version).toBe(STORE_VERSION);
		expect(data?.autoSwitch).toEqual(DEFAULT_AUTO_SWITCH_SETTINGS);
	});

	it("turns stored dates into Dates and drops a cached OAuth token", async () => {
		writeStore({
			version: STORE_VERSION,
			activeProfileId: "work",
			profiles: [
				rawProfile({
					oauthToken: "enc:old",
					tokenCreatedAt: "2026-11-02T00:00:00.000Z",
					lastUsedAt: "2026-11-03T00:00:00.000Z",
					usage: { sessionUsagePercent: 5, lastUpdated: "2026-11-04T00:00:00.000Z" },
					rateLimitEvents: [
						{
							type: "session",
							hitAt: "2026-11-05T00:00:00.000Z",
							resetAt: "2026-11-05T05:00:00.000Z",
						},
					],
				}),
				rawProfile({ id: "plain", name: "Plain" }),
			],
		});
		for (const data of [loadProfileStore(store()), await loadProfileStoreAsync(store())]) {
			const [work, plain] = data?.profiles ?? [];
			expect(work.oauthToken).toBeUndefined();
			expect(work).not.toHaveProperty("tokenCreatedAt");
			expect(work.createdAt).toBeInstanceOf(Date);
			expect(work.lastUsedAt?.toISOString()).toBe("2026-11-03T00:00:00.000Z");
			expect(work.usage?.lastUpdated).toBeInstanceOf(Date);
			expect(work.rateLimitEvents?.[0].resetAt).toBeInstanceOf(Date);
			expect(plain.lastUsedAt).toBeUndefined();
			expect(plain.usage).toBeUndefined();
			expect(plain.rateLimitEvents).toBeUndefined();
			expect(data?.migratedProfileIds).toBeUndefined();
		}
	});
});

describe("moving profiles off the shared ~/.claude", () => {
	it("gives each shared profile its own folder and marks it for a new sign-in", () => {
		writeStore({
			version: STORE_VERSION,
			activeProfileId: "work",
			migratedProfileIds: ["earlier"],
			profiles: [
				rawProfile({ configDir: path.join(h.home, ".claude") }),
				rawProfile({ id: "tilde", name: "!!!", configDir: "~/.claude" }),
				rawProfile({ id: "own", configDir: "/elsewhere" }),
				rawProfile({ id: "none", configDir: undefined }),
			],
		});
		const data = loadProfileStore(store());
		const byId = Object.fromEntries((data?.profiles ?? []).map((p) => [p.id, p]));
		expect(byId.work.configDir).toBe(path.join(profilesDir(), "work-account"));
		// A name with no letter or digit lands in "primary", not in a folder named "-".
		expect(byId.tilde.configDir).toBe(path.join(profilesDir(), "primary"));
		expect(byId.own.configDir).toBe("/elsewhere");
		expect(byId.none.configDir).toBeUndefined();
		expect(data?.migratedProfileIds).toEqual(["earlier", "work", "tilde"]);
		expect(
			readFileSync(path.join(profilesDir(), "work-account", ".profile-id"), "utf-8"),
		).toBe("work");
	});

	it("reuses the folder it marked before, and numbers a folder owned by another profile", () => {
		mkdirSync(path.join(profilesDir(), "work-account"), { recursive: true });
		writeFileSync(path.join(profilesDir(), "work-account", ".profile-id"), "someone-else", "utf-8");
		mkdirSync(path.join(profilesDir(), "work-account-2"), { recursive: true });
		mkdirSync(path.join(profilesDir(), "work-account-3"), { recursive: true });
		writeFileSync(path.join(profilesDir(), "work-account-3", ".profile-id"), "work\n", "utf-8");
		writeStore({
			version: STORE_VERSION,
			activeProfileId: "work",
			profiles: [rawProfile({ configDir: path.join(h.home, ".claude") })],
		});
		const data = loadProfileStore(store());
		// -2 exists without a marker: taken. -3 carries this profile's id: ours.
		expect(data?.profiles[0].configDir).toBe(path.join(profilesDir(), "work-account-3"));
	});

	it("treats an unreadable marker as someone else's folder", () => {
		mkdirSync(path.join(profilesDir(), "work-account", ".profile-id"), { recursive: true });
		writeStore({
			version: STORE_VERSION,
			activeProfileId: "work",
			profiles: [rawProfile({ configDir: path.join(h.home, ".claude") })],
		});
		const data = loadProfileStore(store());
		expect(data?.profiles[0].configDir).toBe(path.join(profilesDir(), "work-account-2"));
	});

	it("keeps a folder it already marked without rewriting the marker", () => {
		writeStore({
			version: STORE_VERSION,
			activeProfileId: "work",
			profiles: [rawProfile({ id: "x", name: " Solo! ", configDir: path.join(h.home, ".claude") })],
		});
		mkdirSync(path.join(profilesDir(), "solo"), { recursive: true });
		writeFileSync(path.join(profilesDir(), "solo", ".profile-id"), "x", "utf-8");
		const data = loadProfileStore(store());
		expect(data?.profiles[0].configDir).toBe(path.join(profilesDir(), "solo"));
		expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(
			"Failed to write marker file",
		);
	});
});

describe("saving", () => {
	const data: ProfileStoreData = {
		version: STORE_VERSION,
		profiles: [],
		activeProfileId: "default",
	};

	it("writes the store readable by its owner only, even over an open file", () => {
		writeFileSync(store(), "{}", { encoding: "utf-8", mode: 0o644 });
		saveProfileStore(store(), data);
		expect(JSON.parse(readFileSync(store(), "utf-8"))).toEqual(data);
		if (!isWindows()) {
			expect(statSync(store()).mode & 0o777).toBe(0o600);
		}
	});

	it("logs a failed save without throwing", () => {
		const blocked = path.join(h.home, "missing-dir", "profiles.json");
		expect(() => saveProfileStore(blocked, data)).not.toThrow();
		expect(existsSync(blocked)).toBe(false);
		expect(console.error).toHaveBeenCalled();
	});
});
