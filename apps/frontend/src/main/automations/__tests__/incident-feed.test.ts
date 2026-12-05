// @vitest-environment node
/**
 * The incident feed process: the Regression Guardian runner in `--feed`
 * mode, the request on its stdin, the Sentry token in its environment only
 * when the rule names a Sentry organization, and each way it ends. The
 * process is a fake child.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const world = vi.hoisted(() => ({
	packaged: false,
	projectEnv: {} as Record<string, string>,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: Record<string, string>; stdio: unknown } }>,
	stdin: [] as string[],
	child: null as unknown,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
}));
vi.mock("../../ci-pipeline-service", () => ({ readMergedProjectEnv: () => world.projectEnv }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonStaticRunnerEnv: () => ({ STATIC: "1" }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: Record<string, string>; stdio: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stdin: { end: (text: string) => world.stdin.push(text) },
				kill: vi.fn(),
			});
			world.child = child;
			return child;
		},
	};
});

import { runFeed } from "../sources-incidents";
import { SourceError } from "../sources";

type Child = { stdout: NodeJS.EventEmitter; kill: ReturnType<typeof vi.fn>; emit(e: string, ...a: unknown[]): boolean };
const child = () => world.child as Child;

/** The feed's limits (sources-incidents.ts). */
const TIMEOUT_MS = 90_000;
const MAX_OUTPUT = 4 * 1024 * 1024;
const project = { id: "p1", path: "/projects/shop" } as Project;
const inbox = { since: "2026-12-01T00:00:00.000Z", trigger: { type: "prod_incident" } as never, seen: ["incident:a"] };
const sentry = { ...inbox, trigger: { type: "prod_incident", org: "acme", project: "shop" } as never };

beforeEach(() => {
	world.packaged = false;
	world.projectEnv = { SENTRY_AUTH_TOKEN: "test-sentry-0000", OTHER: "x" };
	world.spawned = [];
	world.stdin = [];
	world.child = null;
});

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.spawned).toHaveLength(1));
}

describe("runFeed", () => {
	it("runs the feed on the project with the request on stdin, and answers its output", async () => {
		const feed = runFeed(project, inbox);
		await started();
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [path.join(backend, "runners", "regression_guardian_runner.py"), "--project-path", "/projects/shop", "--feed", "--since", inbox.since],
			options: { cwd: backend, env: { STATIC: "1" }, stdio: ["pipe", "pipe", "ignore"] },
		});
		expect(JSON.parse(world.stdin[0])).toEqual({ trigger: inbox.trigger, seen: ["incident:a"] });
		child().stdout.emit("data", Buffer.from("REGRESSION_GUARDIAN_FEED:"));
		child().stdout.emit("data", Buffer.from("{}\n"));
		child().emit("close", 0);
		await expect(feed).resolves.toBe("REGRESSION_GUARDIAN_FEED:{}\n");
	});

	it("gives the Sentry token to a rule on a Sentry organization only, from the packaged backend", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const feed = runFeed(project, sentry);
		await started();
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		expect(world.spawned[0].options.env).toEqual({ STATIC: "1", SENTRY_AUTH_TOKEN: "test-sentry-0000" });
		child().emit("close", 0);
		await feed;

		world.spawned = [];
		world.projectEnv = {};
		const withoutToken = runFeed(project, sentry);
		await started();
		expect(world.spawned[0].options.env).toEqual({ STATIC: "1" });
		child().emit("close", 0);
		await withoutToken;
	});

	it("stops a feed that writes too much, and keeps what it read", async () => {
		const feed = runFeed(project, inbox);
		await started();
		child().stdout.emit("data", Buffer.alloc(MAX_OUTPUT + 1, "x"));
		expect(child().kill).toHaveBeenCalledWith("SIGTERM");
		child().emit("close", null);
		expect((await feed).length).toBe(MAX_OUTPUT + 1);
	});

	it("fails when the runner cannot start", async () => {
		const feed = runFeed(project, inbox);
		await started();
		child().emit("error", new Error("spawn python3 ENOENT"));
		await expect(feed).rejects.toEqual(new SourceError("source_failed", "spawn python3 ENOENT"));
	});

	it("gives up on a feed that takes too long", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const feed = runFeed(project, inbox);
			await started();
			const outcome = expect(feed).rejects.toThrow("The incident feed took too long");
			await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
			await outcome;
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
		} finally {
			vi.useRealTimers();
		}
	});
});
