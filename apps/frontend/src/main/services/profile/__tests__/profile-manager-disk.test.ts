/**
 * @vitest-environment node
 *
 * profiles.json on a real disk: the shapes the reader refuses, the active
 * profile switch, a write that fails half way, the migration that finds
 * nothing to do, and the id made without crypto.randomUUID.
 */

import { promises as fsp, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { APIProfile, ProfilesFile } from "@shared/types/profile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import("../../../../__tests__/helpers/fake-safe-storage");
	return {
		app: { getPath: () => paths.userData },
		safeStorage: sharedFakeSafeStorage().safeStorage,
	};
});

import {
	atomicModifyProfiles,
	decodeProfilesFromDisk,
	encodeProfilesForDisk,
	generateProfileId,
	loadProfilesFile,
	migrateProfilesSecrets,
	prepareProfilesForDisk,
	saveProfilesFile,
	setActiveAPIProfile,
	withProfilesLock,
} from "../profile-manager";

const EMPTY: ProfilesFile = { profiles: [], activeProfileId: null, version: 1 };

function profile(id: string): APIProfile {
	return { id, name: id, baseUrl: "https://api.example.test", apiKey: "sk-test-0000", createdAt: 1, updatedAt: 1 };
}

const profilesPath = () => path.join(paths.userData, "auto-claude", "profiles.json");

function writeRaw(content: string): void {
	mkdirSync(path.dirname(profilesPath()), { recursive: true });
	writeFileSync(profilesPath(), content);
}

beforeEach(() => {
	paths.userData = mkdtempSync(path.join(tmpdir(), "profile-disk-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	rmSync(paths.userData, { recursive: true, force: true });
});

describe("files without a profile list", () => {
	it("are encoded, prepared and decoded as they are", async () => {
		const odd = { activeProfileId: null, version: 1 } as unknown as ProfilesFile;
		expect(encodeProfilesForDisk(odd)).toBe(odd);
		expect(decodeProfilesFromDisk(odd)).toBe(odd);
		await expect(prepareProfilesForDisk(odd)).resolves.toBeUndefined();
	});
});

describe("loadProfilesFile", () => {
	it.each([
		["a JSON value that is no object", "null"],
		["a number", "3"],
		["profiles that are no list", '{"profiles": {}, "activeProfileId": null, "version": 1}'],
		["a profile that is no object", '{"profiles": [null], "activeProfileId": null, "version": 1}'],
		["a profile missing its dates", '{"profiles": [{"id": "a", "name": "a", "baseUrl": "u", "apiKey": "k"}], "activeProfileId": null, "version": 1}'],
		["an active id that is no text", '{"profiles": [], "activeProfileId": 4, "version": 1}'],
		["no version", '{"profiles": [], "activeProfileId": "a"}'],
	])("reads %s as no profile", async (_label, content) => {
		writeRaw(content);
		expect(await loadProfilesFile()).toEqual(EMPTY);
	});
});

describe("saveProfilesFile", () => {
	it("refuses to leave a file it cannot restrict to its owner", async () => {
		vi.spyOn(fsp, "chmod").mockRejectedValueOnce(new Error("EPERM"));
		await expect(saveProfilesFile({ ...EMPTY, profiles: [profile("a")] })).rejects.toThrow(
			"Failed to set secure file permissions on profiles file",
		);
	});
});

describe("setActiveAPIProfile", () => {
	beforeEach(async () => {
		await saveProfilesFile({ ...EMPTY, profiles: [profile("a"), profile("b")] });
	});

	it("makes a known profile active, then none", async () => {
		expect((await setActiveAPIProfile("b")).activeProfileId).toBe("b");
		expect((await loadProfilesFile()).activeProfileId).toBe("b");
		expect((await setActiveAPIProfile(null)).activeProfileId).toBeNull();
		expect((await loadProfilesFile()).activeProfileId).toBeNull();
	});

	it("refuses an unknown profile and leaves the file as it was", async () => {
		await setActiveAPIProfile("a");
		await expect(setActiveAPIProfile("ghost")).rejects.toThrow("API profile not found: ghost");
		expect((await loadProfilesFile()).activeProfileId).toBe("a");
	});
});

describe("withProfilesLock", () => {
	it("creates the file it locks, empty", async () => {
		expect(await withProfilesLock(async () => "done")).toBe("done");
		expect(JSON.parse(readFileSync(profilesPath(), "utf-8"))).toEqual(EMPTY);
	});

	it("goes on when another process created the file first", async () => {
		const realWrite = fsp.writeFile.bind(fsp);
		vi.spyOn(fsp, "writeFile").mockImplementationOnce(async (file, data, options) => {
			await realWrite(file, JSON.stringify({ ...EMPTY, profiles: [profile("theirs")] }));
			return realWrite(file, data, options as never);
		});
		expect(await withProfilesLock(loadProfilesFile)).toEqual({ ...EMPTY, profiles: [profile("theirs")] });
	});

	it("passes on any other failure to create it", async () => {
		vi.spyOn(fsp, "writeFile").mockRejectedValueOnce(Object.assign(new Error("EACCES"), { code: "EACCES" }));
		const fn = vi.fn(async () => "never");
		await expect(withProfilesLock(fn)).rejects.toThrow("EACCES");
		expect(fn).not.toHaveBeenCalled();
	});
});

describe("atomicModifyProfiles", () => {
	it("removes its temporary file when the swap fails, and keeps the old file", async () => {
		await saveProfilesFile({ ...EMPTY, profiles: [profile("a")] });
		vi.spyOn(fsp, "rename").mockRejectedValueOnce(new Error("EXDEV"));

		await expect(atomicModifyProfiles((file) => ({ ...file, profiles: [] }))).rejects.toThrow("EXDEV");

		expect(readdirSync(path.dirname(profilesPath())).filter((name) => name.endsWith(".tmp"))).toEqual([]);
		expect((await loadProfilesFile()).profiles.map((p) => p.id)).toEqual(["a"]);
	});

	it("passes on a failed write even when there is no temporary file to remove", async () => {
		await saveProfilesFile(EMPTY);
		vi.spyOn(fsp, "writeFile").mockRejectedValueOnce(new Error("ENOSPC"));
		await expect(atomicModifyProfiles((file) => file)).rejects.toThrow("ENOSPC");
	});
});

describe("migrateProfilesSecrets", () => {
	it("has nothing to do without a file", async () => {
		expect(await migrateProfilesSecrets()).toBe(false);
	});

	it("leaves a file it does not recognise alone", async () => {
		writeRaw('{"profiles": "none"}');
		expect(await migrateProfilesSecrets()).toBe(false);
		expect(readFileSync(profilesPath(), "utf-8")).toBe('{"profiles": "none"}');
	});
});

describe("generateProfileId", () => {
	it("builds a version 4 id itself when crypto.randomUUID is missing", () => {
		vi.stubGlobal("crypto", {});
		const ids = new Set(Array.from({ length: 20 }, () => generateProfileId()));
		expect(ids.size).toBe(20);
		for (const id of ids) {
			expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		}
	});
});
