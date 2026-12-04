/**
 * Plugin marketplace channels: the catalog, and installing or removing a
 * plugin in the registered project the renderer names by id; the creator
 * writes each plugin type's settings, a README and its entry in local.json
 * once, and never over an existing plugin.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	userData: "",
	catalog: vi.fn((): unknown => [{ id: "lint" }]),
	listInstalled: vi.fn((p: string): unknown => [{ project: p }]),
	install: vi.fn((p: string, id: string): unknown => ({ project: p, pluginId: id })),
	uninstall: vi.fn((..._args: unknown[]) => undefined),
}));
vi.mock("electron", () => ({
	app: { getPath: () => h.userData },
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
	shell: { openPath: vi.fn(async () => "") },
}));
vi.mock("../../app-logger", () => ({ appLog: { info: vi.fn(), error: vi.fn() } }));
vi.mock("../../plugin-marketplace/project-skills", () => ({
	installPlugin: h.install,
	listInstalledPlugins: h.listInstalled,
	loadPluginCatalog: h.catalog,
	uninstallPlugin: h.uninstall,
}));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => (id === "p1" ? { path: "/work/shop" } : undefined) },
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerPluginMarketplaceHandlers } from "../plugin-marketplace-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, payload?: unknown) => h.handlers.get(channel)?.({}, payload);
h.userData = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-channels-"));
afterAll(() => fs.rmSync(h.userData, { recursive: true, force: true }));
const marketplace = () => path.join(h.userData, "plugin-marketplace");
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, "utf-8"));
const base = { name: "My plugin", description: "Does a thing", version: "1.0.0" };

beforeEach(() => {
	h.handlers.clear();
	fs.rmSync(marketplace(), { recursive: true, force: true });
	registerPluginMarketplaceHandlers();
});

describe("catalog and project plugins", () => {
	it("answer the catalog, or its error", async () => {
		await expect(call(C.PLUGIN_MARKETPLACE_GET_CATALOG)).resolves.toEqual({ success: true, data: [{ id: "lint" }] });
		h.catalog.mockImplementationOnce(() => {
			throw new Error("catalog unreadable");
		});
		await expect(call(C.PLUGIN_MARKETPLACE_GET_CATALOG)).resolves.toEqual({
			success: false,
			error: "catalog unreadable",
		});
		h.catalog.mockImplementationOnce(() => {
			throw "boom";
		});
		await expect(call(C.PLUGIN_MARKETPLACE_GET_CATALOG)).resolves.toEqual({ success: false, error: "Unknown error" });
	});

	it("list, install and uninstall in the folder of the registered project", async () => {
		await expect(call(C.PLUGIN_MARKETPLACE_GET_INSTALLED, { projectId: "p1" })).resolves.toEqual({
			success: true,
			data: [{ project: "/work/shop" }],
		});
		await expect(call(C.PLUGIN_MARKETPLACE_INSTALL, { projectId: "p1", pluginId: "lint" })).resolves.toEqual({
			success: true,
			data: { project: "/work/shop", pluginId: "lint" },
		});
		await expect(call(C.PLUGIN_MARKETPLACE_UNINSTALL, { projectId: "p1", pluginId: "lint" })).resolves.toEqual({
			success: true,
		});
		expect(h.uninstall).toHaveBeenCalledWith("/work/shop", "lint");
	});

	it("refuse without a project id, an unknown project or without a plugin", async () => {
		const cases: [unknown, string][] = [
			[null, "No project selected"],
			[{ projectId: 3 }, "No project selected"],
			[{ projectId: "ghost" }, "Unknown project"],
			[{ projectId: "p1" }, "No plugin named"],
			[{ projectId: "p1", pluginId: "" }, "No plugin named"],
		];
		for (const [payload, error] of cases) {
			await expect(call(C.PLUGIN_MARKETPLACE_INSTALL, payload)).resolves.toEqual({ success: false, error });
			await expect(call(C.PLUGIN_MARKETPLACE_UNINSTALL, payload)).resolves.toEqual({ success: false, error });
		}
		await expect(call(C.PLUGIN_MARKETPLACE_GET_INSTALLED, { projectId: "ghost" })).resolves.toEqual({
			success: false,
			error: "Unknown project",
		});
		expect(h.install).not.toHaveBeenCalled();
	});

	it("answer a default message when the skill store threw something that is not an error", async () => {
		for (const fn of [h.listInstalled, h.install, h.uninstall]) {
			fn.mockImplementationOnce(() => {
				throw "boom";
			});
		}
		await expect(call(C.PLUGIN_MARKETPLACE_GET_INSTALLED, { projectId: "p1" })).resolves.toEqual({
			success: false,
			error: "Unknown error",
		});
		await expect(call(C.PLUGIN_MARKETPLACE_INSTALL, { projectId: "p1", pluginId: "x" })).resolves.toEqual({
			success: false,
			error: "Installation failed",
		});
		await expect(call(C.PLUGIN_MARKETPLACE_UNINSTALL, { projectId: "p1", pluginId: "x" })).resolves.toEqual({
			success: false,
			error: "Uninstall failed",
		});
	});
});

describe("plugin creator", () => {
	const create = (data: Record<string, unknown>) =>
		call(C.PLUGIN_MARKETPLACE_CREATE, { ...base, ...data }) as Promise<{ success: boolean; data?: { path: string } }>;

	it("writes each type's settings with their defaults", async () => {
		const cases: [Record<string, unknown>, Record<string, unknown>][] = [
			[{ type: "agent", id: "a1", triggerKeywords: " review, ,lint " }, { systemPrompt: "", triggers: ["review", "lint"] }],
			[{ type: "agent", id: "a2", systemPrompt: "Be brief", triggerKeywords: "  " }, { systemPrompt: "Be brief" }],
			[{ type: "integration", id: "i1" }, { authType: "none" }],
			[
				{ type: "integration", id: "i2", authType: "oauth", apiEndpoint: "https://api.example" },
				{ authType: "oauth", apiEndpoint: "https://api.example" },
			],
			[{ type: "theme", id: "t1" }, { themeData: { "--color-primary": "#8b5cf6", "--color-background": "#0a0a1a" } }],
			[
				{ type: "theme", id: "t2", primaryColor: "#111111", backgroundColor: "#222222" },
				{ themeData: { "--color-primary": "#111111", "--color-background": "#222222" } },
			],
			[{ type: "custom-prompt", id: "c1", templateContent: "Do X" }, { content: "Do X" }],
			[{ type: "spec-template", id: "s1" }, { content: "" }],
			[{ type: "other", id: "o1" }, {}],
		];
		for (const [data, extra] of cases) {
			const result = await create(data);
			const dir = path.join(marketplace(), "local", String(data.id));
			expect(result).toEqual({ success: true, data: { path: dir } });
			expect(readJson(path.join(dir, "plugin.config.json"))).toEqual({
				id: data.id,
				name: "My plugin",
				type: data.type,
				version: "1.0.0",
				description: "Does a thing",
				...extra,
			});
			expect(fs.readFileSync(path.join(dir, "README.md"), "utf-8")).toBe(
				`# My plugin\n\nDoes a thing\n\n## Type\n\n\`${data.type}\`\n\n## Version\n\n\`1.0.0\`\n`,
			);
		}
		expect(readJson(path.join(marketplace(), "local.json")).localPlugins).toHaveLength(cases.length);
	});

	it("keeps the plugins already in local.json, and lists a folder once", async () => {
		const known = path.join(marketplace(), "local", "kept");
		fs.mkdirSync(marketplace(), { recursive: true });
		const again = path.join(marketplace(), "local", "again");
		fs.writeFileSync(
			path.join(marketplace(), "local.json"),
			JSON.stringify({ localPlugins: [{ path: known, enabled: false }, { path: again, enabled: true }] }),
		);
		await create({ type: "agent", id: "again" });
		expect(readJson(path.join(marketplace(), "local.json")).localPlugins).toEqual([
			{ path: known, enabled: false },
			{ path: again, enabled: true },
		]);
	});

	it("never writes over an existing plugin, and answers a write that failed", async () => {
		await create({ type: "agent", id: "dup" });
		await expect(create({ type: "agent", id: "dup" })).resolves.toEqual({
			success: false,
			error: 'A plugin with ID "dup" already exists',
		});
		// local.json is a folder: it cannot be read (the default is used) nor written.
		fs.rmSync(path.join(marketplace(), "local.json"));
		fs.mkdirSync(path.join(marketplace(), "local.json"));
		await expect(create({ type: "agent", id: "fails" })).resolves.toMatchObject({ success: false });
	});
});
