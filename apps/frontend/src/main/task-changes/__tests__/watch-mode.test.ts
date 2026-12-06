/**
 * @vitest-environment node
 *
 * Where file-system events get lost (a WSL distribution seen from Windows, a
 * share, a Windows drive seen from WSL), the live list is polled instead.
 */
import { describe, expect, it } from "vitest";
import { needsPolling } from "../watch-mode";

const windows = { windows: true, wsl: false, automountRoot: "/mnt/" };
const wsl = { windows: false, wsl: true, automountRoot: "/mnt/" };
const linux = { windows: false, wsl: false, automountRoot: "/mnt/" };

describe("needsPolling", () => {
	it("polls UNC paths on Windows, watches local drives", () => {
		expect(needsPolling("\\\\wsl$\\Ubuntu\\home\\me\\repo", windows)).toBe(true);
		expect(needsPolling("\\\\wsl.localhost\\Ubuntu\\repo", windows)).toBe(true);
		expect(needsPolling("//server/share/repo", windows)).toBe(true);
		expect(needsPolling("C:\\Repositories\\repo", windows)).toBe(false);
	});

	it("polls a Windows drive seen from WSL, watches the distribution's own disk", () => {
		expect(needsPolling("/mnt/c/Repositories/repo", wsl)).toBe(true);
		expect(needsPolling("/mnt/d", wsl)).toBe(true);
		expect(needsPolling("/home/me/repositories/repo", wsl)).toBe(false);
		expect(needsPolling("/mnt/data-disk/repo", wsl)).toBe(false);
	});

	it("follows a custom automount root, with or without its final slash", () => {
		const custom = { ...wsl, automountRoot: "/win" };
		expect(needsPolling("/win/c/repo", custom)).toBe(true);
		expect(needsPolling("/mnt/c/repo", custom)).toBe(false);
	});

	it("watches everywhere on a plain Linux or macOS", () => {
		expect(needsPolling("/mnt/c/repo", linux)).toBe(false);
		expect(needsPolling("/Users/me/repo", linux)).toBe(false);
	});
});
