/**
 * Opening a link with the app's own defaults (Electron's shell, the real
 * spawn, the WSL path of this machine), an opener still running after the
 * settle delay (a success), one that fails twice over, a relative path kept as
 * it is, and an Obsidian link whose failure is not an Error.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	opened: [] as string[],
	spawned: [] as string[][],
	child: "missing" as "missing" | "hangs" | "opens",
	refusal: undefined as unknown,
}));

vi.mock("electron", () => ({
	shell: {
		openExternal: async (url: string) => {
			h.opened.push(url);
			if (h.refusal !== undefined) throw h.refusal;
		},
	},
}));

class FakeChild extends EventEmitter {
	unref = vi.fn();
}
let children: FakeChild[] = [];

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const spawn = (command: string, args: string[]) => {
		h.spawned.push([command, ...args]);
		const child = new FakeChild();
		children.push(child);
		if (h.child === "opens") queueMicrotask(() => child.emit("exit", 0));
		if (h.child === "missing") {
			queueMicrotask(() => {
				child.emit("error", new Error("ENOENT"));
				// A late exit after the error changes nothing.
				child.emit("exit", 0);
			});
		}
		return child;
	};
	return { ...actual, spawn, default: { ...actual, spawn } };
});

import { openExternalUrl, wslToWindowsPath } from "../open-external";

beforeEach(() => {
	h.opened = [];
	h.spawned = [];
	h.child = "missing";
	h.refusal = undefined;
	children = [];
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
});

it("keeps a relative path as it is", () => {
	expect(wslToWindowsPath("notes/a.md", "/mnt/", "Ubuntu")).toBe("notes/a.md");
});

describe("with the app's own defaults", () => {
	it("opens a link through Electron's shell", async () => {
		await openExternalUrl("https://example.com/docs", { wsl: false });
		expect(h.opened).toEqual(["https://example.com/docs"]);
		expect(h.spawned).toEqual([]);
	});

	it("tries the Linux openers with the real spawn when the shell refuses, an error followed by an exit counting once", async () => {
		h.refusal = new Error("No application");
		await expect(openExternalUrl("https://example.com/docs", { wsl: false, linux: true })).rejects.toThrow(
			/Unable to open https:\/\/example.com\/docs in a browser \(No application\)/,
		);
		expect(h.spawned.length).toBeGreaterThan(1);
		expect(h.spawned.every((args) => args.at(-1) === "https://example.com/docs")).toBe(true);
	});

	it("names a WSL note with this machine's distribution for Windows", async () => {
		vi.stubEnv("WSL_DISTRO_NAME", "Ubuntu-Test");
		await expect(openExternalUrl("obsidian://open?path=%2Fhome%2Fme%2Fvault%2Fn.md", { wsl: true })).rejects.toThrow(
			/Unable to open obsidian:\/\/open\?path=%5C%5Cwsl\.localhost%5CUbuntu-Test%5Chome%5Cme%5Cvault%5Cn\.md in Obsidian from WSL/,
		);
	});
});

it("counts an opener still running after the settle delay as a success", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	h.child = "hangs";
	h.refusal = new Error("No application");
	const opening = openExternalUrl("https://example.com/docs", { wsl: false, linux: true });
	await vi.advanceTimersByTimeAsync(3000);
	await expect(opening).resolves.toBeUndefined();
	expect(h.spawned).toHaveLength(1);
	expect(children[0].unref).toHaveBeenCalled();
});

it("says why an Obsidian link failed even when the refusal is not an Error", async () => {
	h.refusal = "no handler for obsidian:";
	await expect(openExternalUrl("obsidian://open?vault=Brain", { wsl: false, linux: false })).rejects.toThrow(
		"Unable to open obsidian://open?vault=Brain in Obsidian (no handler for obsidian:).",
	);
});

it("opens an Obsidian link with a Linux scheme opener when the shell cannot", async () => {
	h.refusal = new Error("No application");
	h.child = "opens";
	await openExternalUrl("obsidian://open?vault=Brain", { wsl: false, linux: true });
	expect(h.spawned).toHaveLength(1);
	expect(h.spawned[0].at(-1)).toBe("obsidian://open?vault=Brain");
});
