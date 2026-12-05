// @vitest-environment node
/**
 * The MCP App scheme wired into Electron (privileged as standard and secure
 * only, each request answered from the open views, a view's frame kept on
 * its view) and the edges of the policy and the view files: a target that is
 * no URL, a bounded list of origins, a views folder or file that is not one.
 * Electron is a stand-in; the files are real.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({
	registerSchemesAsPrivileged: vi.fn(),
	handle: vi.fn(),
}));
vi.mock("electron", () => ({ protocol: electron }));

import { guardMcpAppFrames, registerMcpAppScheme, serveMcpAppScheme } from "./register";
import { buildViewCsp } from "./view-csp";
import { _resetMcpAppViews, isMcpAppFrameNavigationAllowed, openMcpAppView } from "./view-protocol";
import { listMcpAppViews, type McpAppViewFile, readMcpAppView } from "./view-store";

const ID = "0123456789abcdef";
const view = (viewId = ID): McpAppViewFile => ({
	viewId,
	server: "weather",
	tool: "forecast",
	resourceUri: "ui://weather/view.html",
	html: "<p>view</p>",
	ui: {},
	toolInput: {},
	toolResult: {},
	createdAt: 1,
});

beforeEach(() => {
	electron.registerSchemesAsPrivileged.mockReset();
	electron.handle.mockReset();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	_resetMcpAppViews();
	vi.restoreAllMocks();
});

describe("the MCP App scheme in Electron", () => {
	it("is privileged as standard and secure, nothing more", () => {
		registerMcpAppScheme();
		expect(electron.registerSchemesAsPrivileged).toHaveBeenCalledWith([
			{ scheme: "workpilot-mcp-app", privileges: { standard: true, secure: true } },
		]);
	});

	it("answers each request from the open views", async () => {
		serveMcpAppScheme();
		const [scheme, handler] = electron.handle.mock.calls[0] as [string, (r: { method: string; url: string }) => Response];
		expect(scheme).toBe("workpilot-mcp-app");
		const { url } = openMcpAppView("task-1", view());
		const served = handler({ method: "GET", url });
		expect(served.status).toBe(200);
		expect(served.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		expect(await served.text()).toContain("<p>view</p>");
		expect(handler({ method: "GET", url: "workpilot-mcp-app://nothing/" }).status).toBe(404);
	});

	it("keeps a view's frame on its view, and leaves the app's own frames alone", () => {
		let listener: (event: unknown) => void = () => undefined;
		const window = { webContents: { on: (_name: string, l: (event: unknown) => void) => (listener = l) } };
		guardMcpAppFrames(window as never);
		const navigation = (event: Record<string, unknown>) => {
			const preventDefault = vi.fn();
			listener({ ...event, preventDefault });
			return preventDefault;
		};

		expect(navigation({ isMainFrame: true, url: "https://anywhere.example/" })).not.toHaveBeenCalled();
		expect(
			navigation({ isMainFrame: false, frame: { url: "workpilot-mcp-app://abc/" }, url: "workpilot-mcp-app://abc/" }),
		).not.toHaveBeenCalled();
		expect(navigation({ isMainFrame: false, frame: null, url: "https://docs.example/" })).not.toHaveBeenCalled();
		const blocked = navigation({
			isMainFrame: false,
			frame: { url: "workpilot-mcp-app://abc/" },
			url: "https://evil.example/",
		});
		expect(blocked).toHaveBeenCalled();
		expect(console.warn).toHaveBeenCalledWith(
			"[main] Blocked an MCP App view's navigation to:",
			"https://evil.example/",
		);
	});

	it("refuses a frame of a view a target that is no URL", () => {
		expect(isMcpAppFrameNavigationAllowed("workpilot-mcp-app://abc/", "not a url")).toBe(false);
	});
});

describe("a view's declared origins", () => {
	it("skips what is not text, and keeps at most 32", () => {
		const declared = [42, ...Array.from({ length: 40 }, (_, i) => `https://h${i}.example`)];
		const csp = buildViewCsp({ csp: { connectDomains: declared } } as never);
		const connect = csp.split("; ").find((d) => d.startsWith("connect-src")) ?? "";
		expect(connect).toContain("https://h31.example");
		expect(connect).not.toContain("https://h32.example");
		expect(connect).not.toContain("42");
	});
});

describe("the view files", () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(path.join(tmpdir(), "mcp-apps-files-"));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("reads nothing from a spec folder that is gone or whose views folder is a file", () => {
		expect(listMcpAppViews([path.join(root, "gone")])).toEqual([]);
		const spec = path.join(root, "spec");
		mkdirSync(spec);
		writeFileSync(path.join(spec, "mcp-apps"), "not a folder");
		expect(readMcpAppView([spec], ID)).toBeNull();
	});

	it("reads no view that is a folder or larger than its cap", () => {
		const folder = path.join(root, "spec", "mcp-apps");
		mkdirSync(path.join(folder, `${ID}.json`), { recursive: true });
		expect(readMcpAppView([path.join(root, "spec")], ID)).toBeNull();

		const other = "fedcba9876543210";
		writeFileSync(path.join(folder, `${other}.json`), JSON.stringify({ ...view(other), html: "x".repeat(6 * 1024 * 1024) }));
		expect(readMcpAppView([path.join(root, "spec")], other)).toBeNull();
	});
});
