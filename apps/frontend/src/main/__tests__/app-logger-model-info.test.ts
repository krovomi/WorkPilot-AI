/**
 * @vitest-environment node
 *
 * What the main process logs carry: each file line is prefixed with the
 * provider and model chosen in the settings, a log folder that cannot be read
 * answers nothing, and the process's unhandled errors reach the log.
 */
import type * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROVIDER_MODELS_MAP } from "../../shared/constants/models";

const h = vi.hoisted(() => ({
	settings: null as Record<string, unknown> | null,
	settingsError: false,
	version: "1.6.1" as string | null,
	logFile: "" as string | (() => string),
	/** Files removed between the folder listing and their stat. */
	vanished: new Set<string>(),
}));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof fs>();
	const statSync = ((p: fs.PathLike, ...rest: unknown[]) => {
		if (h.vanished.has(String(p))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
		return (real.statSync as (...a: unknown[]) => unknown)(p, ...rest);
	}) as typeof real.statSync;
	return { ...real, statSync, default: { ...real, statSync } };
});

const log = vi.hoisted(() => ({
	initialize: () => {
		throw new Error("already initialized");
	},
	transports: {
		file: {
			maxSize: 0,
			fileName: "",
			level: "" as string | false,
			getFile: () => ({ path: typeof h.logFile === "function" ? h.logFile() : h.logFile }),
		},
		console: { level: "debug" as string | false },
	},
	debug: vi.fn(),
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
}));

const frontendLog = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));

vi.mock("electron-log/main.js", () => ({ default: log }));
vi.mock("../colored-logs", () => ({ frontendLog }));
vi.mock("../settings-utils", () => ({
	readSettingsFile: () => {
		if (h.settingsError) throw new Error("unreadable settings");
		return h.settings;
	},
}));
vi.mock("electron", () => ({
	app: {
		getVersion: () => {
			if (h.version === null) throw new Error("no app");
			return h.version;
		},
		getLocale: () => "fr-FR",
		isPackaged: false,
		getPath: () => "/user-data",
	},
}));

async function loadLogger() {
	vi.resetModules();
	return import("../app-logger");
}

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "app-logger-info-"));
	h.settings = null;
	h.settingsError = false;
	h.version = "1.6.1";
	h.logFile = path.join(dir, "logs", "main.log");
	h.vanished.clear();
	vi.clearAllMocks();
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("a file line", () => {
	it("starts with the provider and the label of the chosen model", async () => {
		const model = PROVIDER_MODELS_MAP.anthropic[0];
		h.settings = { selectedProvider: "anthropic", defaultModel: model.value };
		const { appLog, getModelInfoString } = await loadLogger();
		expect(getModelInfoString()).toBe(`[anthropic:${model.label}]`);

		appLog.debug("planning", 1);
		appLog.info("started");
		appLog.warn("slow");
		appLog.error("failed", { code: 2 });
		appLog.log("plain");
		const prefix = `[anthropic:${model.label}]`;
		expect(log.debug).toHaveBeenCalledWith(prefix, "planning", 1);
		expect(log.info).toHaveBeenCalledWith(prefix, "started");
		expect(log.warn).toHaveBeenCalledWith(prefix, "slow");
		expect(log.error).toHaveBeenCalledWith(prefix, "failed", { code: 2 });
		expect(log.info).toHaveBeenCalledWith(prefix, "plain");
		expect(frontendLog.debug).toHaveBeenCalledWith("planning", 1);
		expect(frontendLog.error).toHaveBeenCalledWith("failed", { code: 2 });
		expect(frontendLog.info).toHaveBeenCalledWith("plain");
	});

	it("names the model by its id when the catalog does not know it", async () => {
		const { getModelInfoString } = await loadLogger();
		h.settings = { selectedProvider: "anthropic", defaultModel: "a-model-of-tomorrow" };
		expect(getModelInfoString()).toBe("[anthropic:a-model-of-tomorrow]");
		h.settings = { selectedProvider: "my-gateway", defaultModel: "house-model" };
		expect(getModelInfoString()).toBe("[my-gateway:house-model]");
	});

	it("says unknown without a choice, and error when the settings cannot be read", async () => {
		const { getModelInfoString } = await loadLogger();
		expect(getModelInfoString()).toBe("[unknown:unknown]");
		h.settings = { selectedProvider: "anthropic" };
		expect(getModelInfoString()).toBe("[unknown:unknown]");
		h.settingsError = true;
		expect(getModelInfoString()).toBe("[error:error]");
	});
});

describe("the log level", () => {
	it("is debug for a beta, info for a release or an app that cannot tell", async () => {
		h.version = "1.7.0-rc.1";
		await loadLogger();
		expect(log.transports.file.level).toBe("debug");
		expect(log.info).toHaveBeenCalledWith("Beta version detected - enhanced logging enabled");
		expect(log.transports.console.level).toBe(false);

		h.version = null;
		await loadLogger();
		expect(log.transports.file.level).toBe("info");
		expect(log.warn).toHaveBeenCalledWith("Failed to detect beta version:", expect.any(Error));
	});
});

describe("a log folder that cannot be read", () => {
	it("answers no folder, no lines and no files", async () => {
		const logger = await loadLogger();
		h.logFile = "";
		expect(logger.getLogsPath()).toBe("");
		expect(log.warn).toHaveBeenCalledWith("Log file path is not available");
		expect(logger.listLogFiles()).toEqual([]);

		h.logFile = () => {
			throw new Error("no file transport");
		};
		expect(logger.getLogsPath()).toBe("");
		expect(log.error).toHaveBeenCalledWith("Failed to get logs path:", expect.any(Error));
		expect(logger.getRecentLogs()).toEqual([]);
		expect(log.error).toHaveBeenCalledWith("Failed to read recent logs:", expect.any(Error));

		// The log "folder" is a file: listing it fails.
		const notAFolder = path.join(dir, "logs");
		writeFileSync(notAFolder, "");
		h.logFile = path.join(notAFolder, "main.log");
		expect(logger.listLogFiles()).toEqual([]);
		expect(log.error).toHaveBeenCalledWith("Failed to list log files:", expect.any(Error));
	});

	it("leaves out a log file gone before it is looked at", async () => {
		const logs = path.join(dir, "logs");
		mkdirSync(logs);
		writeFileSync(path.join(logs, "main.log"), "[info] hello\n");
		writeFileSync(path.join(logs, "main.old.log"), "");
		h.vanished.add(path.join(logs, "main.old.log"));
		const logger = await loadLogger();
		expect(logger.listLogFiles().map((f) => f.name)).toEqual(["main.log"]);
		expect(log.warn).toHaveBeenCalledWith(
			`Could not stat log file ${path.join(logs, "main.old.log")}:`,
			expect.any(Error),
		);
	});
});

it("writes the process's unhandled errors to the log", async () => {
	const handlers: Record<string, (value: unknown) => void> = {};
	const on = vi.spyOn(process, "on").mockImplementation(((event: string, handler: (value: unknown) => void) => {
		handlers[event] = handler;
		return process;
	}) as typeof process.on);
	const { setupErrorLogging } = await loadLogger();
	setupErrorLogging();
	on.mockRestore();

	const crash = new Error("crash");
	handlers.uncaughtException(crash);
	handlers.unhandledRejection("rejected");
	expect(log.error).toHaveBeenCalledWith("Uncaught exception:", crash);
	expect(log.error).toHaveBeenCalledWith("Unhandled rejection:", "rejected");
	expect(log.info).toHaveBeenCalledWith("Error logging initialized");
});
