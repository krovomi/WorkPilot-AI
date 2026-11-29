import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileDevice, MobilePlan } from "../../shared/types/mobile";

/** What a fake child process does once spawned. */
interface Script {
	stdout?: string | Buffer;
	stderr?: string;
	code?: number | null;
	error?: Error;
	/** Never closes on its own (a log stream, a hung tool). */
	hang?: boolean;
	/** spawn itself throws. */
	throws?: boolean;
}

const h = vi.hoisted(() => ({
	scripts: [] as Array<{
		match: (cmd: string, args: string[]) => boolean;
		script: Script | (() => Script);
	}>,
	calls: [] as Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }>,
	procs: [] as Array<{ cmd: string; kill: ReturnType<typeof vi.fn> }>,
	existsSync: null as null | ((p: string) => boolean),
}));

vi.mock("node:child_process", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	return {
		spawn: (cmd: string, a?: unknown, b?: unknown) => {
			const args = Array.isArray(a) ? (a as string[]) : [];
			const opts = ((Array.isArray(a) ? b : a) ?? {}) as Record<string, unknown>;
			h.calls.push({ cmd, args, opts });
			const found = h.scripts.find((s) => s.match(cmd, args));
			const script =
				typeof found?.script === "function" ? found.script() : (found?.script ?? {});
			if (script.throws) throw new Error(`cannot start ${cmd}`);
			const proc = Object.assign(new Emitter(), {
				stdout: new Emitter(),
				stderr: new Emitter(),
				kill: vi.fn(),
				unref: vi.fn(),
			});
			h.procs.push({ cmd, kill: proc.kill });
			setTimeout(() => {
				if (script.error) {
					proc.emit("error", script.error);
					return;
				}
				if (script.stdout !== undefined) {
					proc.stdout.emit(
						"data",
						Buffer.isBuffer(script.stdout)
							? script.stdout
							: Buffer.from(script.stdout, "utf-8"),
					);
				}
				if (script.stderr) proc.stderr.emit("data", Buffer.from(script.stderr, "utf-8"));
				if (!script.hang) proc.emit("close", script.code === undefined ? 0 : script.code);
			}, 0);
			return proc;
		},
	};
});

vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return {
		...real,
		existsSync: (p: string) => (h.existsSync ? h.existsSync(p) : real.existsSync(p)),
	};
});

import { MobileService, OUTPUT_BUFFER_LINES } from "../mobile-service";

function on(
	match: (cmd: string, args: string[]) => boolean,
	script: Script | (() => Script),
) {
	h.scripts.push({ match, script });
}

const isRunner = (cmd: string, args: string[]) =>
	cmd === "py" && args[0]?.endsWith("mobile_runner.py");

function result(plan: MobilePlan): string {
	return `noise\n__MOBILE_RESULT__:${JSON.stringify(plan)}\n`;
}

const STACK = {
	framework: "flutter",
	platforms: ["android", "ios"] as const,
	projectDir: "/proj/app",
	packageId: "com.example.app",
	evidence: [],
	notes: "",
	isCrossPlatform: true,
	commands: { android: { run: "flutter run" }, ios: { run: "flutter run -d ios" } },
};

function plan(extra: Partial<MobilePlan> = {}): MobilePlan {
	return {
		success: true,
		isMobile: true,
		stack: STACK as unknown as MobilePlan["stack"],
		...extra,
	};
}

function device(extra: Partial<MobileDevice> = {}): MobileDevice {
	return {
		id: "Pixel_8",
		name: "Pixel 8",
		platform: "android",
		kind: "emulator",
		state: "",
		runtime: "",
		isBooted: true,
		...extra,
	};
}

describe("MobileService", () => {
	let backend: string;
	let service: MobileService;

	beforeEach(() => {
		h.scripts.length = 0;
		h.calls.length = 0;
		h.procs.length = 0;
		h.existsSync = null;
		backend = mkdtempSync(path.join(tmpdir(), "wp-mobile-"));
		mkdirSync(path.join(backend, "runners"));
		writeFileSync(path.join(backend, "runners", "mobile_runner.py"), "", "utf-8");
		service = new MobileService();
		service.configure("py", backend);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
	});

	afterEach(() => {
		vi.useRealTimers();
		rmSync(backend, { recursive: true, force: true });
	});

	async function detected(p: MobilePlan = plan()) {
		on(isRunner, { stdout: result(p) });
		return service.detect("/proj");
	}

	describe("detect", () => {
		it("runs the runner without credentials and keeps its plan", async () => {
			const phases: string[] = [];
			const plans: MobilePlan[] = [];
			service.on("phase", (p) => phases.push(p));
			service.on("plan", (p) => plans.push(p));
			const p = plan();
			expect(await detected(p)).toEqual(p);
			expect(service.getPlan()).toEqual(p);
			expect(plans).toEqual([p]);
			expect(phases).toEqual(["detecting", "idle"]);

			const call = h.calls[0];
			expect(call.args.slice(1)).toEqual(["--project-dir", "/proj", "--action", "plan"]);
			expect(call.opts.cwd).toBe(backend);
			const env = call.opts.env as Record<string, string>;
			expect(env.PYTHONUTF8).toBe("1");
			expect(env.PYTHONIOENCODING).toBe("utf-8");
		});

		it("cancels a detection still running when a new one starts", async () => {
			on(isRunner, { hang: true });
			void service.detect("/proj");
			await new Promise((r) => setTimeout(r, 5));
			h.scripts.length = 0;
			await detected();
			expect(h.procs[0].kill).toHaveBeenCalled();
		});

		it("reports the runner's stderr when it printed no result", async () => {
			on(isRunner, { stderr: "Traceback: boom\n", code: 1 });
			expect(await service.detect("/proj")).toEqual({
				success: false,
				isMobile: false,
				error: "Traceback: boom",
			});
		});

		it("reports a runner that could not start", async () => {
			on(isRunner, { error: new Error("ENOENT py") });
			expect((await service.detect("/proj")).error).toBe("ENOENT py");
		});

		it("kills a runner that hangs past the detection timeout", async () => {
			vi.useFakeTimers();
			on(isRunner, { hang: true });
			const pending = service.detect("/proj");
			await vi.advanceTimersByTimeAsync(45_000);
			expect(h.procs[0].kill).toHaveBeenCalled();
			// The fake does not close on kill: the promise stays pending, as a dead
			// runner's "close" is what settles it in real life.
			void pending;
		});

		it("says so when the backend cannot be found", async () => {
			h.existsSync = () => false;
			const fresh = new MobileService();
			const plans: MobilePlan[] = [];
			fresh.on("plan", (p) => plans.push(p));
			const p = await fresh.detect("/proj");
			expect(p.success).toBe(false);
			expect(p.error).toMatch(/backend could not be located/);
			expect(plans).toEqual([p]);
			expect(await fresh.refreshDevices("/proj")).toEqual({
				success: false,
				isMobile: false,
				error: "Backend not found",
			});
			expect(await fresh.profile("/proj")).toEqual({
				success: false,
				isMobile: false,
				error: "Backend not found",
			});
		});

		it("finds the backend in the source tree when none was configured", async () => {
			const fresh = new MobileService();
			fresh.configure("py");
			fresh.configure();
			on(isRunner, { stdout: result(plan()) });
			await fresh.detect("/proj");
			// apps/frontend/src/main → apps/backend, or the cwd's apps/backend.
			expect(h.calls[0].opts.cwd).toMatch(/backend$/);
			// The answer is remembered for the next call.
			await fresh.refreshDevices("/proj");
			expect(h.calls[1].opts.cwd).toBe(h.calls[0].opts.cwd);
		});
	});

	it("refreshes the devices for the platforms asked", async () => {
		on(isRunner, { stdout: result(plan({ devices: [device()] })) });
		const p = await service.refreshDevices("/proj", ["android", "ios"]);
		expect(p.devices).toHaveLength(1);
		expect(h.calls[0].args.slice(1)).toEqual([
			"--project-dir",
			"/proj",
			"--action",
			"devices",
			"--platform",
			"android",
			"--platform",
			"ios",
		]);
		await service.refreshDevices("/proj");
		expect(h.calls[1].args).not.toContain("--platform");
	});

	it("reads the profile without cancelling a running detection", async () => {
		on(isRunner, () =>
			h.calls.length === 1 ? { hang: true } : { stdout: result(plan()) },
		);
		void service.detect("/proj");
		await new Promise((r) => setTimeout(r, 5));
		const profile = await service.profile("/proj");
		expect(profile.success).toBe(true);
		expect(h.calls[1].args.slice(-2)).toEqual(["--action", "profile"]);
		expect(h.procs[0].kill).not.toHaveBeenCalled();
	});

	describe("launch", () => {
		it("refuses before any detection", async () => {
			expect(await service.launch("/proj", "android", device())).toEqual({
				success: false,
				error: "Detect the project before launching.",
			});
		});

		it("refuses a platform the stack has no run command for", async () => {
			await detected(plan({ stack: { ...STACK, commands: {} } as never }));
			expect((await service.launch("/proj", "ios", device())).error).toBe(
				"No run command is known for ios on a flutter project.",
			);
		});

		it("refuses a platform whose toolchain is not ready", async () => {
			await detected(
				plan({
					platforms: {
						android: { platform: "android", ok: false, blocker: "No SDK", checks: [] },
					},
				}),
			);
			expect(await service.launch("/proj", "android", device())).toEqual({
				success: false,
				error: "No SDK",
			});
			expect(h.calls).toHaveLength(1);
		});

		it("boots an AVD, deploys onto its serial, captures a frame and follows the app's log", async () => {
			vi.useFakeTimers();
			await (async () => {
				on(isRunner, { stdout: result(plan({ platforms: { android: { platform: "android", ok: true, blocker: "", checks: [] } } })) });
				const p = service.detect("/proj");
				await vi.advanceTimersByTimeAsync(1);
				await p;
			})();
			let bootPolls = 0;
			on((c, a) => c === "adb" && a[0] === "wait-for-device", { code: 1 });
			on(
				(c, a) => c === "adb" && a.includes("sys.boot_completed"),
				() => ({ stdout: ++bootPolls < 2 ? "0\n" : "1\n" }),
			);
			on((c, a) => c === "adb" && a[0] === "devices", {
				stdout:
					"List of devices attached\nemulator-5554\tdevice\nemulator-5556\tdevice\n",
			});
			on((c, a) => c === "adb" && a[1] === "emulator-5554" && a.includes("avd"), {
				stdout: "Other_AVD\r\nOK\n",
			});
			on((c, a) => c === "adb" && a[1] === "emulator-5556" && a.includes("avd"), {
				stdout: "Pixel_8\nOK\n",
			});
			on((c) => c === "flutter run", { stdout: "Built app.apk\n\nInstalled\n" });
			on((c, a) => c === "adb" && a.includes("screencap"), {
				stdout: Buffer.from([0x89, 0x50]),
			});
			on((c, a) => c === "adb" && a.includes("pidof"), { stdout: "4242\n" });
			on((c, a) => c === "adb" && a.includes("logcat"), {
				stdout: "E/App: crash\n",
				hang: true,
			});

			const events: string[] = [];
			const shots: string[] = [];
			service.on("phase", (p) => events.push(`phase:${p}`));
			service.on("status", (s) => events.push(`status:${s}`));
			service.on("screenshot", (s) => shots.push(s));

			const pending = service.launch("/proj", "android", device({ isBooted: false }));
			await vi.advanceTimersByTimeAsync(2_100);
			const outcome = await pending;
			await vi.advanceTimersByTimeAsync(1);

			expect(outcome).toEqual({ success: true });
			expect(events).toEqual([
				"phase:booting",
				"status:Booting Pixel 8…",
				"phase:building",
				"status:Building and installing…",
				"phase:running",
				"status:Running on device.",
			]);
			const emulator = h.calls.find((c) => c.cmd === "emulator");
			expect(emulator?.args).toEqual(["-avd", "Pixel_8", "-no-snapshot-load"]);
			expect(emulator?.opts).toEqual({ detached: true, stdio: "ignore" });
			const build = h.calls.find((c) => c.cmd === "flutter run");
			expect(build?.opts.cwd).toBe("/proj/app");
			expect(build?.opts.shell).toBe(true);
			expect((build?.opts.env as Record<string, string> | undefined)?.ANDROID_SERIAL).toBe(
				"emulator-5556",
			);
			expect(shots).toEqual(["data:image/png;base64,iVA="]);
			const logcat = h.calls.find((c) => c.args.includes("logcat"));
			expect(logcat?.args).toEqual([
				"-s",
				"emulator-5556",
				"logcat",
				"-v",
				"brief",
				"--pid",
				"4242",
			]);
			const state = service.getState();
			expect(state).toMatchObject({
				phase: "running",
				platform: "android",
				deviceId: "emulator-5556",
			});
			expect(state.output.split("\n")).toEqual([
				"$ flutter run",
				"Built app.apk",
				"Installed",
				"E/App: crash",
			]);

			const stopped = vi.fn();
			service.on("stopped", stopped);
			service.stop();
			expect(stopped).toHaveBeenCalled();
			expect(service.getState().phase).toBe("stopped");
			const logProc = h.procs.find((p, i) => h.calls[i].args.includes("logcat"));
			expect(logProc?.kill).toHaveBeenCalled();
		});

		it("reports an emulator that never finishes booting", async () => {
			vi.useFakeTimers();
			on(isRunner, { stdout: result(plan()) });
			const d = service.detect("/proj");
			await vi.advanceTimersByTimeAsync(1);
			await d;
			on((c, a) => c === "adb" && a.includes("sys.boot_completed"), { stdout: "0" });
			const errors: string[] = [];
			service.on("error", (e) => errors.push(e));
			const pending = service.launch("/proj", "android", device({ isBooted: false }));
			await vi.advanceTimersByTimeAsync(182_000);
			const outcome = await pending;
			expect(outcome.success).toBe(false);
			expect(outcome.error).toMatch(/did not finish booting in time/);
			expect(errors).toEqual([outcome.error]);
			expect(service.getState().phase).toBe("error");
		});

		it("reports a failed build with its exit code, and a build that could not start", async () => {
			await detected();
			on((c) => c === "flutter run", { code: 3 });
			const serialDevice = device({ id: "emulator-5554" });
			expect(await service.launch("/proj", "android", serialDevice)).toEqual({
				success: false,
				error: "Build or install failed (exit code 3).",
			});
			expect(service.getState().deviceId).toBe("emulator-5554");

			h.scripts.length = 0;
			on((c) => c === "flutter run", { error: new Error("spawn sh ENOENT") });
			expect((await service.launch("/proj", "android", serialDevice)).error).toBe(
				"Build or install failed (exit code 1).",
			);
			expect(service.getState().output).toContain("spawn sh ENOENT");

			h.scripts.length = 0;
			on((c) => c === "flutter run", { code: null });
			expect((await service.launch("/proj", "android", serialDevice)).error).toBe(
				"Build or install failed (exit code 1).",
			);
		});

		it("boots an iOS simulator and streams its error log", async () => {
			await detected();
			on((c) => c === "open", { code: 1 });
			on((c, a) => c === "xcrun" && a.includes("screenshot"), { stdout: "" });
			on((c, a) => c === "xcrun" && a.includes("stream"), { error: new Error("gone") });
			const sim = device({ id: "UDID-1", platform: "ios", kind: "simulator", isBooted: false });
			expect(await service.launch("/proj", "ios", sim)).toEqual({ success: true });
			await new Promise((r) => setTimeout(r, 5));
			expect(h.calls.find((c) => c.cmd === "xcrun")?.args).toEqual(["simctl", "boot", "UDID-1"]);
			expect(h.calls.find((c) => c.cmd === "open")?.args).toEqual(["-a", "Simulator"]);
			expect(h.calls.find((c) => c.args.includes("stream"))?.args).toEqual([
				"simctl",
				"spawn",
				"UDID-1",
				"log",
				"stream",
				"--level",
				"error",
			]);
			// No ANDROID_SERIAL for iOS.
			const build = h.calls.find((c) => c.cmd === "flutter run -d ios");
			expect((build?.opts.env as Record<string, string> | undefined)?.ANDROID_SERIAL).toBeUndefined();
			expect(build).toBeDefined();
		});

		it("reports a simulator that refused to boot", async () => {
			await detected();
			on((c, a) => c === "xcrun" && a[1] === "boot", { code: 149 });
			const sim = device({ id: "U", platform: "ios", kind: "simulator", isBooted: false });
			expect((await service.launch("/proj", "ios", sim)).error).toBe(
				"xcrun exited with code 149",
			);
		});

		it("reports a non-Error failure as text", async () => {
			await detected();
			on((c) => c === "flutter run", { throws: true });
			// spawn throwing inside the build promise rejects launch's try block.
			const outcome = await service.launch("/proj", "android", device({ kind: "physical", id: "R58" }));
			expect(outcome).toEqual({ success: false, error: "cannot start flutter run" });
		});

		it("streams the whole device's warnings when the app has no pid yet", async () => {
			await detected();
			on((c, a) => c === "adb" && a.includes("pidof"), { stdout: "" });
			on((c, a) => c === "adb" && a.includes("logcat"), { throws: true });
			const phone = device({ id: "R58", kind: "physical" });
			expect(await service.launch("/proj", "android", phone)).toEqual({ success: true });
			const logcat = h.calls.find((c) => c.args.includes("logcat"));
			expect(logcat?.args.slice(-1)).toEqual(["*:W"]);
		});

		it("skips the pid lookup when the stack names no package", async () => {
			await detected(plan({ stack: { ...STACK, packageId: "", projectDir: "" } as never }));
			on((c, a) => c === "adb" && a[0] === "devices", { stdout: "List\n" });
			on((c, a) => c === "adb" && a.includes("logcat"), { hang: true });
			const outcome = await service.launch("/proj", "android", device());
			expect(outcome.success).toBe(true);
			expect(h.calls.some((c) => c.args.includes("pidof"))).toBe(false);
			// No serial found: no "-s", and the build runs in the project folder.
			const logcat = h.calls.find((c) => c.args.includes("logcat"));
			expect(logcat?.args[0]).toBe("logcat");
			expect(h.calls.find((c) => c.cmd === "flutter run")?.opts.cwd).toBe("/proj");
			expect(service.getState().deviceId).toBe("Pixel_8");
			service.stop();
		});
	});

	describe("captureScreenshot", () => {
		it("uses the only emulator when its name cannot be read", async () => {
			on((c, a) => c === "adb" && a[0] === "devices", {
				stdout: "List\nemulator-5554\tdevice\nemulator-5556\toffline\nR58\tdevice\n",
			});
			on((c, a) => c === "adb" && a.includes("avd"), { error: new Error("x") });
			on((c, a) => c === "adb" && a.includes("screencap"), { stdout: "PNG" });
			expect(await service.captureScreenshot("android", device())).toBe(
				`data:image/png;base64,${Buffer.from("PNG").toString("base64")}`,
			);
			expect(h.calls.at(-1)?.args.slice(0, 2)).toEqual(["-s", "emulator-5554"]);
		});

		it("returns null when the tool fails", async () => {
			on((c) => c === "xcrun", { error: new Error("no xcrun") });
			expect(
				await service.captureScreenshot("ios", device({ id: "", platform: "ios" })),
			).toBeNull();
			expect(h.calls[0].args).toContain("booted");
		});
	});

	it("keeps only the last lines of output", async () => {
		await detected();
		const lines = Array.from({ length: OUTPUT_BUFFER_LINES + 5 }, (_, i) => `l${i}`);
		on((c) => c === "flutter run", { stdout: lines.join("\n"), code: 2 });
		await service.launch("/proj", "android", device({ id: "emulator-1" }));
		const kept = service.getState().output.split("\n");
		expect(kept).toHaveLength(OUTPUT_BUFFER_LINES);
		expect(kept.at(-1)).toBe(`l${OUTPUT_BUFFER_LINES + 4}`);
	});

	it("stops quietly when nothing runs", () => {
		const stopped = vi.fn();
		service.on("stopped", stopped);
		service.stop();
		expect(stopped).not.toHaveBeenCalled();
		expect(service.getState().phase).toBe("idle");
	});
});
