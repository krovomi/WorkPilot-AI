/**
 * @vitest-environment node
 *
 * The dynamic scan of a page, with a stand-in for the hidden window whose
 * DevTools answers come from a scripted page: its accessibility tree, the
 * focus after each Tab, its open dialogs. The window may not leave the
 * page's origin, and is torn down whatever happens.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Stop = { key: string; tag: string; label: string; top: number; left: number; width: number; height: number; outlineVisible: boolean; href: string; inDialog: boolean };

const page = vi.hoisted(() => ({
	load: "ok" as "ok" | "fail" | "hang",
	finalUrl: "",
	tree: { nodes: [] as unknown[] } as { nodes?: unknown[] } | null,
	info: {} as Record<string, unknown> | null,
	/** The focus after each Tab, in order; null when it lands on nothing. */
	stops: [] as Array<Stop | null>,
	dialogs: [] as string[] | null,
	/** Per dialog: whether it has a control to focus, and how many Tabs stay inside. */
	dialogFocus: [] as boolean[],
	dialogTabsInside: [] as number[],
	attached: true,
	detachThrows: false,
	commands: [] as string[],
	windows: [] as Array<{ options: unknown; destroyed: boolean; webContents: EventEmitter & Record<string, unknown> }>,
	permission: null as null | ((wc: unknown, permission: string, callback: (granted: boolean) => void) => void),
	cleared: 0,
	clearFails: false,
}));

vi.mock("electron", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		BrowserWindow: class {
			destroyed = false;
			webContents: EventEmitter & Record<string, unknown>;
			constructor(public options: unknown) {
				let tabs = 0;
				let dialog = -1;
				let insideLeft = 0;
				const wc = Object.assign(new EventEmitter(), {
					openHandler: null as null | (() => unknown),
					setWindowOpenHandler(handler: () => unknown) {
						wc.openHandler = handler;
					},
					loadURL: (url: string) => {
						page.finalUrl ||= url;
						if (page.load === "fail") return Promise.reject(new Error("ERR_CONNECTION_REFUSED"));
						if (page.load === "hang") return new Promise(() => undefined);
						return Promise.resolve();
					},
					getURL: () => page.finalUrl,
					debugger: {
						attach: () => undefined,
						isAttached: () => page.attached,
						detach: () => {
							if (page.detachThrows) throw new Error("gone");
						},
						sendCommand: async (method: string, params?: { expression?: string }) => {
							page.commands.push(method);
							if (method === "Accessibility.getFullAXTree") return page.tree;
							if (method === "Input.dispatchKeyEvent") {
								if ((params as { type?: string })?.type === "keyDown") {
									if (dialog >= 0) insideLeft -= 1;
									else tabs += 1;
								}
								return {};
							}
							if (method !== "Runtime.evaluate") return {};
							const expression = params?.expression ?? "";
							if (expression.includes("createTreeWalker")) return { result: { value: page.info ?? undefined } };
							if (expression.includes("const el = document.activeElement;")) {
								return { result: { value: page.stops[tabs - 1] ?? null } };
							}
							if (expression.includes('setAttribute("data-wp-a11y-dialog"')) return { result: { value: page.dialogs ?? undefined } };
							const focusing = /data-wp-a11y-dialog="(\d+)"\]'\);\n/.exec(expression);
							if (focusing) {
								const i = Number(focusing[1]);
								if (!page.dialogFocus[i]) return { result: { value: false } };
								dialog = i;
								insideLeft = page.dialogTabsInside[i] ?? 0;
								return { result: { value: true } };
							}
							if (expression.startsWith("Boolean(document.activeElement")) return { result: { value: insideLeft >= 0 } };
							return { result: {} };
						},
					},
				});
				this.webContents = wc as unknown as EventEmitter & Record<string, unknown>;
				page.windows.push(this);
			}
			destroy() {
				this.destroyed = true;
			}
		},
		session: {
			fromPartition: () => ({
				setPermissionRequestHandler: (handler: NonNullable<typeof page.permission>) => {
					page.permission = handler;
				},
				clearStorageData: async () => {
					page.cleared += 1;
					if (page.clearFails) throw new Error("busy");
				},
			}),
		},
	};
});
vi.mock("../../ipc-handlers/_backend-fetch", () => ({ getBackendUrl: () => "http://127.0.0.1:9000" }));

import { runDynamicScan } from "../dynamic-scan";

const URL = "http://localhost:3000/";

function stop(key: string, extra: Partial<Stop> = {}): Stop {
	return { key, tag: "BUTTON", label: key, top: 10, left: 10, width: 120, height: 44, outlineVisible: true, href: "", inDialog: false, ...extra };
}

const GOOD_PAGE = {
	lang: "en",
	title: "Shop",
	skipTargetExists: true,
	samples: [{ text: "Hello", color: "rgb(0, 0, 0)", background: "rgb(255, 255, 255)", fontSizePx: 16, fontWeight: 400, selector: "p" }],
};

beforeEach(() => {
	page.load = "ok";
	page.finalUrl = "";
	page.tree = { nodes: [{ role: { value: "button" }, name: { value: "Buy" } }, { role: { value: "generic" }, ignored: true }] };
	page.info = { ...GOOD_PAGE };
	page.stops = [];
	page.dialogs = [];
	page.dialogFocus = [];
	page.dialogTabsInside = [];
	page.attached = true;
	page.detachThrows = false;
	page.commands = [];
	page.windows = [];
	page.permission = null;
	page.cleared = 0;
	page.clearFails = false;
});

afterEach(() => {
	vi.useRealTimers();
});

const rules = (violations: Array<{ ruleId: string }>) => [...new Set(violations.map((v) => v.ruleId))].sort();

describe("runDynamicScan", () => {
	it("walks the focus until it comes back to the start, and reads the page", async () => {
		page.stops = [stop("skip", { tag: "A", href: "#main" }), null, stop("buy"), stop("skip", { tag: "A", href: "#main" }), stop("never")];

		const result = await runDynamicScan(URL, "AA");

		expect(result.url).toBe(URL);
		expect(result.focusStops).toBe(2);
		expect(rules(result.violations)).toEqual([]);
		expect(page.commands.filter((c) => c === "Input.dispatchKeyEvent")).toHaveLength(8);
		expect(page.windows[0].options).toMatchObject({
			show: false,
			webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
		});
		expect(page.windows[0].destroyed).toBe(true);
		expect(page.cleared).toBe(1);
	});

	it("reports what the page lacks, and a dialog that lets the focus out", async () => {
		page.info = { lang: "", title: "", samples: [] };
		page.tree = null;
		page.stops = [stop("a"), stop("b", { inDialog: true })];
		page.dialogs = ["Settings", "Help", "Empty"];
		page.dialogFocus = [true, true, false];
		page.dialogTabsInside = [20, 2];

		const result = await runDynamicScan(URL, "AA");

		expect(result.focusStops).toBe(2);
		expect(rules(result.violations)).toEqual(expect.arrayContaining(["dialog-focus", "page-lang", "page-title"]));
		const dialogIssues = result.violations.filter((v) => v.ruleId === "dialog-focus");
		expect(dialogIssues).toHaveLength(1);
	});

	it("reads a page that answers nothing as an empty one", async () => {
		page.info = null;
		page.dialogs = null;
		page.tree = {};
		const result = await runDynamicScan(URL, "A");
		expect(result.focusStops).toBe(0);
		expect(rules(result.violations)).toEqual(expect.arrayContaining(["no-focusable", "page-lang", "page-title"]));
	});

	it("reports the URL the page ended on", async () => {
		page.finalUrl = "http://localhost:3000/home";
		expect((await runDynamicScan(URL, "AA")).url).toBe("http://localhost:3000/home");
	});

	it("keeps the window on the page's origin, with no new window and no permission", async () => {
		await runDynamicScan(URL, "AA");
		const wc = page.windows[0].webContents;
		expect((wc.openHandler as () => unknown)()).toEqual({ action: "deny" });

		const navigate = (event: string, target: string) => {
			const preventDefault = vi.fn();
			wc.emit(event, { preventDefault }, target);
			return preventDefault.mock.calls.length > 0;
		};
		expect(navigate("will-navigate", "http://localhost:3000/cart")).toBe(false);
		expect(navigate("will-navigate", "https://evil.example.test/")).toBe(true);
		expect(navigate("will-redirect", "http://localhost:4000/")).toBe(true);
		expect(navigate("will-redirect", "not a url")).toBe(true);

		const granted = vi.fn();
		page.permission?.(null, "media", granted);
		expect(granted).toHaveBeenCalledWith(false);
	});

	it("tears the window down when the page does not load", async () => {
		page.load = "fail";
		page.attached = false;
		await expect(runDynamicScan(URL, "AA")).rejects.toThrow("ERR_CONNECTION_REFUSED");
		expect(page.windows[0].destroyed).toBe(true);
		expect(page.cleared).toBe(1);
	});

	it("gives up on a page that does not load in time", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		page.load = "hang";
		const scan = runDynamicScan(URL, "AA");
		const outcome = expect(scan).rejects.toThrow("The page did not load in time.");
		await vi.advanceTimersByTimeAsync(20_000);
		await outcome;
		expect(page.windows[0].destroyed).toBe(true);
	});

	it("finishes even when the debugger is already gone and the session cannot be cleared", async () => {
		page.detachThrows = true;
		page.clearFails = true;
		await expect(runDynamicScan(URL, "AA")).resolves.toMatchObject({ url: URL });
		expect(page.windows[0].destroyed).toBe(true);
	});
});
