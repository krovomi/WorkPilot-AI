/**
 * Error reporting from the main process: on only with a DSN and in a packaged
 * app (or SENTRY_DEV), sample rates read from the build or the environment
 * within 0..1, the person's switch obeyed mid-session, every event cleaned of
 * user paths before it leaves, and the same settings passed to the backend.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/constants/ipc";

const h = vi.hoisted(() => ({
	packaged: false,
	settings: {} as Record<string, unknown> | null,
	init: vi.fn(),
	on: new Map<string, (...args: unknown[]) => void>(),
	handle: new Map<string, (...args: unknown[]) => unknown>(),
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return h.packaged;
		},
		getVersion: () => "1.6.1",
	},
	ipcMain: {
		on: (channel: string, listener: (...args: unknown[]) => void) => h.on.set(channel, listener),
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handle.set(channel, handler),
	},
}));
vi.mock("@sentry/electron/main", () => ({ init: h.init }));
vi.mock("../settings-utils", () => ({ readSettingsFile: () => h.settings }));

type Options = {
	dsn: string;
	environment: string;
	release: string;
	enabled: boolean;
	tracesSampleRate: number;
	profilesSampleRate: number;
	beforeSend(event: unknown): unknown;
};

const BUILD = ["__SENTRY_DSN__", "__SENTRY_TRACES_SAMPLE_RATE__", "__SENTRY_PROFILES_SAMPLE_RATE__"] as const;
const DSN = "https://public-key-0000@example.invalid/1";

async function start(): Promise<{ options: Options; sentry: typeof import("../sentry") }> {
	vi.resetModules();
	h.init.mockClear();
	const sentry = await import("../sentry");
	sentry.initSentryMain();
	return { options: h.init.mock.calls[0][0] as Options, sentry };
}

beforeEach(() => {
	h.packaged = false;
	h.settings = {};
	h.on.clear();
	h.handle.clear();
	vi.stubEnv("SENTRY_DSN", "");
	vi.stubEnv("SENTRY_DEV", "");
	vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "");
	vi.stubEnv("SENTRY_PROFILES_SAMPLE_RATE", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
	for (const name of BUILD) delete (globalThis as Record<string, unknown>)[name];
});

describe("error reporting", () => {
	it("stays off without a DSN, and the backend gets no Sentry settings", async () => {
		h.packaged = true;
		const { options, sentry } = await start();
		expect(options).toMatchObject({ dsn: "", enabled: false, environment: "production", release: "auto-claude@1.6.1" });
		expect(sentry.getSentryEnvForSubprocess()).toEqual({});
	});

	it("is on in a packaged app with a DSN, in development only with SENTRY_DEV", async () => {
		vi.stubEnv("SENTRY_DSN", DSN);
		let { options } = await start();
		expect(options).toMatchObject({ dsn: DSN, enabled: false, environment: "development", tracesSampleRate: 0, profilesSampleRate: 0 });

		vi.stubEnv("SENTRY_DEV", "true");
		({ options } = await start());
		expect(options.enabled).toBe(true);

		vi.stubEnv("SENTRY_DEV", "");
		h.packaged = true;
		({ options } = await start());
		expect(options).toMatchObject({ enabled: true, tracesSampleRate: 0.1, profilesSampleRate: 0.1 });
	});

	it("takes the build's values first, and sample rates only within 0..1", async () => {
		Object.assign(globalThis, {
			__SENTRY_DSN__: "https://build-key-0000@example.invalid/2",
			__SENTRY_TRACES_SAMPLE_RATE__: "0.25",
			__SENTRY_PROFILES_SAMPLE_RATE__: "",
		});
		vi.stubEnv("SENTRY_DSN", DSN);
		vi.stubEnv("SENTRY_PROFILES_SAMPLE_RATE", "0.5");
		let { options } = await start();
		expect(options).toMatchObject({ dsn: "https://build-key-0000@example.invalid/2", tracesSampleRate: 0.25, profilesSampleRate: 0.5 });

		Object.assign(globalThis, { __SENTRY_TRACES_SAMPLE_RATE__: "2", __SENTRY_PROFILES_SAMPLE_RATE__: "lots" });
		({ options } = await start());
		expect(options).toMatchObject({ tracesSampleRate: 0, profilesSampleRate: 0 });
		vi.stubEnv("SENTRY_PROFILES_SAMPLE_RATE", "-1");
		Object.assign(globalThis, { __SENTRY_PROFILES_SAMPLE_RATE__: "" });
		({ options } = await start());
		expect(options.profilesSampleRate).toBe(0);
	});

	it("gives the page the same configuration", async () => {
		vi.stubEnv("SENTRY_DSN", DSN);
		vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "0.3");
		await start();
		expect(h.handle.get(IPC_CHANNELS.GET_SENTRY_CONFIG)?.()).toEqual({ dsn: DSN, tracesSampleRate: 0.3, profilesSampleRate: 0 });
	});
});

describe("an error event", () => {
	it("leaves cleaned of user paths while the switch is on, and not at all once it is off", async () => {
		const { options } = await start();
		const event = { message: "ENOENT /home/alice/projects/app/a.ts" };
		expect(JSON.stringify(options.beforeSend(event))).not.toContain("alice");

		h.on.get(IPC_CHANNELS.SENTRY_STATE_CHANGED)?.({}, false);
		expect(options.beforeSend({ message: "boom" })).toBeNull();
		h.on.get(IPC_CHANNELS.SENTRY_STATE_CHANGED)?.({}, true);
		expect(options.beforeSend({ message: "boom" })).not.toBeNull();
	});

	it("is never sent when the person switched reporting off before the start", async () => {
		h.settings = { sentryEnabled: false };
		let { options } = await start();
		expect(options.beforeSend({ message: "boom" })).toBeNull();

		for (const saved of [null, { sentryEnabled: undefined }]) {
			h.settings = saved;
			({ options } = await start());
			expect(options.beforeSend({ message: "boom" })).not.toBeNull();
		}
	});
});

it("the backend gets the DSN, the rates and the development switch", async () => {
	vi.stubEnv("SENTRY_DSN", DSN);
	vi.stubEnv("SENTRY_DEV", "true");
	vi.stubEnv("SENTRY_TRACES_SAMPLE_RATE", "1");
	const { sentry } = await start();
	expect(sentry.getSentryEnvForSubprocess()).toEqual({
		SENTRY_DSN: DSN,
		SENTRY_TRACES_SAMPLE_RATE: "1",
		SENTRY_PROFILES_SAMPLE_RATE: "0",
		SENTRY_DEV: "true",
	});
});
