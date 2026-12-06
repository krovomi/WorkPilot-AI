import { describe, expect, it } from "vitest";
import { exclusivePackageManagerOf, withPackageManagerTurn } from "../package-manager-lock";

function deferred<T = void>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("exclusivePackageManagerOf", () => {
	it.each([
		["pnpm", "pnpm"],
		["/home/me/.local/share/pnpm/pnpm", "pnpm"],
		["C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.CMD", "pnpm"],
		['"C:\\Program Files\\nodejs\\pnpm.cmd"', "pnpm"],
		["/opt/homebrew/bin/brew", "brew"],
		["/home/linuxbrew/.linuxbrew/bin/brew", "brew"],
	])("queues %s", (command, manager) => {
		expect(exclusivePackageManagerOf(command)).toBe(manager);
	});

	it.each([
		"npm",
		"C:\\Program Files\\nodejs\\npm.cmd",
		"/usr/local/bin/npm",
		"/home/me/.local/bin/hermes",
		"C:\\Users\\me\\.local\\bin\\claude.exe",
		"/usr/bin/bash",
		"powershell.exe",
		"/usr/local/bin/pnpm-helper",
	])("lets %s run beside the others", (command) => {
		expect(exclusivePackageManagerOf(command)).toBeNull();
	});
});

describe("withPackageManagerTurn", () => {
	it("runs two pnpm steps one after the other, even when the first fails", async () => {
		const events: string[] = [];
		const first = deferred();
		const a = withPackageManagerTurn("pnpm", async () => {
			events.push("a:start");
			await first.promise;
			events.push("a:end");
		});
		const b = withPackageManagerTurn("pnpm", async () => {
			events.push("b:start");
			return "b";
		});
		await tick();
		expect(events).toEqual(["a:start"]);

		first.reject(new Error("pnpm failed"));
		await expect(a).rejects.toThrow("pnpm failed");
		await expect(b).resolves.toBe("b");
		expect(events).toEqual(["a:start", "b:start"]);
	});

	it("lets pnpm and Homebrew, and any step without a manager, run at the same time", async () => {
		const events: string[] = [];
		const gate = deferred();
		const hold = (name: string) => async () => {
			events.push(`${name}:start`);
			await gate.promise;
		};
		const runs = [
			withPackageManagerTurn("pnpm", hold("pnpm")),
			withPackageManagerTurn("brew", hold("brew")),
			withPackageManagerTurn(null, hold("npm")),
			withPackageManagerTurn(null, hold("self")),
		];
		await tick();
		expect(events.sort()).toEqual(["brew:start", "npm:start", "pnpm:start", "self:start"]);
		gate.resolve();
		await Promise.all(runs);
	});

	it("starts at once again once the queue has drained", async () => {
		await withPackageManagerTurn("brew", async () => undefined);
		await tick();
		let started = false;
		const run = withPackageManagerTurn("brew", async () => {
			started = true;
		});
		await tick();
		expect(started).toBe(true);
		await run;
	});
});
