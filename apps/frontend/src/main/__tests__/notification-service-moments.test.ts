/**
 * The "needs you" notifications around a task: the desktop click that opens
 * it, a project's own switches, messages about a project, the Telegram
 * approval button that a task leaving its state voids, and a remote approval
 * the app cannot apply (closed, or no answer from the page).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/constants";

type Options = { title: string; body: string; silent: boolean };

const h = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	shown: [] as { options: { title: string; body: string; silent: boolean }; click?: () => void }[],
	supported: true,
	beep: vi.fn(),
	warn: vi.fn(),
	settings: {} as Record<string, unknown> | (() => never),
	projects: [] as { id: string; settings?: Record<string, unknown> }[],
	sendNtfy: vi.fn(async (..._args: unknown[]) => true as boolean),
	sendTelegram: vi.fn(async (..._args: unknown[]) => true as boolean),
	poller: null as null | {
		deps: {
			approvals: { consume(token: string): unknown };
			approve(taskId: string): Promise<string>;
			reply(key: string): string;
			log(text: string, error?: unknown): void;
		};
		configured: unknown[];
	},
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn),
		removeHandler: (channel: string) => h.handlers.delete(channel),
	},
	Notification: class {
		static isSupported = () => h.supported;
		private readonly entry: (typeof h.shown)[number];
		constructor(options: Options) {
			this.entry = { options };
		}
		on(event: string, listener: () => void) {
			if (event === "click") this.entry.click = listener;
		}
		show() {
			h.shown.push(this.entry);
		}
	},
	shell: { beep: h.beep },
}));

vi.mock("../settings-utils", () => ({
	readSettingsFile: () => (typeof h.settings === "function" ? h.settings() : h.settings),
}));
vi.mock("../project-store", () => ({ projectStore: { getProjects: () => h.projects } }));
vi.mock("../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../app-logger", () => ({ appLog: { warn: h.warn } }));
vi.mock("../needs-you/channels", async (importOriginal) => ({
	...(await importOriginal<typeof import("../needs-you/channels")>()),
	sendNtfy: (...args: unknown[]) => h.sendNtfy(...args),
	sendTelegram: (...args: unknown[]) => h.sendTelegram(...args),
}));
vi.mock("../needs-you/telegram-poller", () => ({
	TelegramApprovalPoller: class {
		constructor(deps: NonNullable<typeof h.poller>["deps"]) {
			h.poller = { deps, configured: [] };
		}
		configure(target: unknown) {
			h.poller?.configured.push(target);
		}
		stop() {
			this.configure(null);
		}
	},
}));

const { notificationService } = await import("../notification-service");

const TOPIC = "workpilot-AbCdEfGhIjKlMnOpQrStUv";
const BOT = "123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjj";
const ALL_ON = { onTaskComplete: true, onTaskFailed: true, onReviewNeeded: true, sound: false };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let window: {
	isDestroyed: () => boolean;
	isMinimized: () => boolean;
	restore: ReturnType<typeof vi.fn>;
	focus: ReturnType<typeof vi.fn>;
	webContents: { send: ReturnType<typeof vi.fn> };
} | null;

function remoteSettings(remoteApproval = true): Record<string, unknown> {
	return {
		notifications: ALL_ON,
		needsYou: {
			ntfy: { enabled: true, topic: TOPIC },
			telegram: { enabled: true, chatId: "42", remoteApproval },
		},
		globalTelegramBotToken: BOT,
	};
}

beforeEach(() => {
	h.shown.length = 0;
	h.supported = true;
	h.projects = [];
	h.settings = remoteSettings();
	h.sendNtfy.mockReset().mockResolvedValue(true);
	h.sendTelegram.mockReset().mockResolvedValue(true);
	h.beep.mockClear();
	h.warn.mockClear();
	window = {
		isDestroyed: () => false,
		isMinimized: () => true,
		restore: vi.fn(),
		focus: vi.fn(),
		webContents: { send: vi.fn() },
	};
	notificationService.initialize(() => window as never, () => true);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("the Telegram approvals", () => {
	it("are listened for only when remote approval is on, and stop with the app", () => {
		const poller = h.poller;
		expect(poller?.configured.at(-1)).toMatchObject({ chatId: "42" });
		h.settings = remoteSettings(false);
		notificationService.refreshRemote();
		expect(poller?.configured.at(-1)).toBeNull();
		h.settings = remoteSettings();
		notificationService.refreshRemote();
		notificationService.stop();
		expect(poller?.configured.at(-1)).toBeNull();

		expect(poller?.deps.reply("approve")).toBe("Approve the plan");
		poller?.deps.log("poll failed");
		poller?.deps.log("poll failed", "boom");
		expect(h.warn).toHaveBeenCalledWith("poll failed", "");
		expect(h.warn).toHaveBeenCalledWith("poll failed", "boom");
	});

	it("void the button of a task that left its plan review", async () => {
		notificationService.notify({ kind: "plan_review", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
		await flush();
		const { token } = h.sendTelegram.mock.calls[0][3] as { token: string };
		notificationService.notify({ kind: "plan_review", taskId: "t2", projectId: "p1", taskTitle: "Add logout" } as never);
		await flush();
		const other = (h.sendTelegram.mock.calls[1][3] as { token: string }).token;

		notificationService.revoke("t1");
		expect(h.poller?.deps.approvals.consume(token)).toBeNull();
		expect(h.poller?.deps.approvals.consume(other)).toMatchObject({ taskId: "t2", action: "approve_plan" });
	});

	it("cannot be applied with the app closed or a page that never answers", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const approve = h.poller?.deps.approve as (taskId: string) => Promise<string>;
		const waiting = approve("t1");
		const [, requestId] = window?.webContents.send.mock.calls[0] ?? [];
		// A result for no request, or with no id, changes nothing.
		await h.handlers.get(IPC_CHANNELS.NEEDS_YOU_APPROVAL_RESULT)?.({}, 7, "approved");
		await h.handlers.get(IPC_CHANNELS.NEEDS_YOU_APPROVAL_RESULT)?.({}, "someone-else", "approved");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(await waiting).toBe("appClosed");
		// Too late: the page's answer no longer counts.
		await h.handlers.get(IPC_CHANNELS.NEEDS_YOU_APPROVAL_RESULT)?.({}, requestId, "approved");

		window = { ...(window as NonNullable<typeof window>), isDestroyed: () => true };
		expect(await approve("t1")).toBe("appClosed");
		window = null;
		expect(await approve("t1")).toBe("appClosed");
	});
});

describe("a task notification", () => {
	it("opens the task from the desktop, bringing the window back", async () => {
		notificationService.notify({ kind: "completed", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
		await flush();
		expect(h.shown).toHaveLength(1);
		h.shown[0].click?.();
		expect(window?.restore).toHaveBeenCalled();
		expect(window?.focus).toHaveBeenCalled();
		expect(window?.webContents.send).toHaveBeenCalledWith(IPC_CHANNELS.NEEDS_YOU_OPEN_TASK, "t1", "p1");

		if (window) window.isMinimized = () => false;
		window?.restore.mockClear();
		h.shown[0].click?.();
		expect(window?.restore).not.toHaveBeenCalled();
		window = null;
		expect(() => h.shown[0].click?.()).not.toThrow();
	});

	it("follows the project's switches, beeps when asked, and logs a lost remote message", async () => {
		h.projects = [{ id: "p1", settings: { notifications: { ...ALL_ON, onTaskComplete: false } } }];
		notificationService.notify({ kind: "completed", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
		expect(h.shown).toHaveLength(0);

		h.projects = [{ id: "p1", settings: { notifications: { ...ALL_ON, sound: true } } }];
		h.supported = false;
		h.sendNtfy.mockResolvedValueOnce(false);
		h.sendTelegram.mockRejectedValueOnce(new Error(`https://api.telegram.org/bot${BOT}/sendMessage`));
		notificationService.notify({ kind: "failed", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
		await flush();
		expect(h.shown).toHaveLength(0);
		expect(h.beep).toHaveBeenCalledTimes(1);
		expect(h.warn).toHaveBeenCalledTimes(2);
		expect(h.warn).toHaveBeenCalledWith("[NeedsYou] A remote notification for task t1 was not delivered");
		expect(JSON.stringify(h.warn.mock.calls)).not.toContain(BOT);
	});

	it("never throws, even when the settings cannot be read", () => {
		h.settings = () => {
			throw new Error("unreadable");
		};
		expect(() =>
			notificationService.notify({ kind: "failed", taskId: "t1", projectId: "p1", taskTitle: "x" } as never),
		).not.toThrow();
		expect(h.warn).toHaveBeenCalledWith("[NeedsYou] Notification failed", expect.any(Error));
	});
});

describe("a message about a project", () => {
	const text = { title: "Compliance gaps", body: "2 controls are missing" };

	it("goes to the desktop and each remote channel under the review switch", async () => {
		h.settings = { ...remoteSettings(), notifications: { ...ALL_ON, sound: true } };
		notificationService.announce("p1", text);
		await flush();
		expect(h.shown.map((n) => n.options)).toEqual([{ ...text, silent: false }]);
		expect(h.sendNtfy).toHaveBeenCalledWith(expect.objectContaining({ url: `https://ntfy.sh/${TOPIC}` }), text.title, text.body);
		expect(h.sendTelegram).toHaveBeenCalledWith(expect.objectContaining({ chatId: "42" }), text.title, text.body);
		expect(h.warn).not.toHaveBeenCalled();

		h.settings = { notifications: { ...ALL_ON, onReviewNeeded: false } };
		notificationService.announce("p1", text);
		expect(h.shown).toHaveLength(1);
	});

	it("is shown without remote channels or desktop support, and a lost copy is logged", async () => {
		h.settings = { notifications: ALL_ON };
		h.supported = false;
		notificationService.announce("p1", text);
		await flush();
		expect(h.shown).toHaveLength(0);
		expect(h.sendNtfy).not.toHaveBeenCalled();

		h.settings = remoteSettings();
		h.sendTelegram.mockRejectedValueOnce(new Error("offline"));
		notificationService.announce("p1", text);
		await flush();
		h.sendNtfy.mockResolvedValueOnce(false);
		notificationService.announce("p1", text);
		await flush();
		expect(h.warn).toHaveBeenCalledTimes(2);
		expect(h.warn).toHaveBeenCalledWith("[NeedsYou] A remote message about project p1 was not delivered");
	});

	it("never throws", () => {
		h.settings = () => {
			throw new Error("unreadable");
		};
		expect(() => notificationService.announce("p1", text)).not.toThrow();
		expect(h.warn).toHaveBeenCalledWith("[NeedsYou] Notification failed", expect.any(Error));
	});
});

it("a test message reports a channel that fails or throws", async () => {
	h.sendNtfy.mockResolvedValueOnce(false);
	h.sendTelegram.mockRejectedValueOnce(new Error("offline"));
	expect(await h.handlers.get(IPC_CHANNELS.NEEDS_YOU_TEST)?.()).toEqual({ ntfy: "failed", telegram: "failed" });
});

it("with no settings saved, every kind shows on the desktop only, and no plan counts as waiting", async () => {
	vi.resetModules();
	const fresh = (await import("../notification-service")).notificationService;
	fresh.initialize(() => window as never);
	h.settings = null as never;
	h.projects = [{ id: "p1" }];
	fresh.notify({ kind: "qa_rejected", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
	await flush();
	expect(h.shown.map((n) => n.options.silent)).toEqual([true]);
	expect(h.sendNtfy).not.toHaveBeenCalled();
	expect(h.sendTelegram).not.toHaveBeenCalled();
	expect(await h.poller?.deps.approve("t1")).toBe("notPending");

	// Only ntfy, then only Telegram.
	h.settings = { needsYou: { ntfy: { enabled: true, topic: TOPIC } } };
	fresh.notify({ kind: "completed", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
	h.settings = { needsYou: { telegram: { enabled: true, chatId: "42" } }, globalTelegramBotToken: BOT };
	fresh.notify({ kind: "completed", taskId: "t1", projectId: "p1", taskTitle: "Add login" } as never);
	await flush();
	expect(h.sendNtfy).toHaveBeenCalledTimes(1);
	expect(h.sendTelegram).toHaveBeenCalledTimes(1);
	fresh.stop();
});
