/**
 * Figma token channels: the status says whether the project's .env or the
 * environment holds a token, never which; setting writes it (or removes it)
 * in the project's .env, refusing a value that is not a token, a project
 * not initialized, or a file it cannot write.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	project: undefined as { path: string; autoBuildPath?: string } | undefined,
	ensureIgnored: vi.fn(async (..._args: unknown[]) => undefined),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.project } }));
vi.mock("../../project-initializer", () => ({ ensureProjectEnvIgnored: h.ensureIgnored }));
vi.mock("../../project-env-file", async () => {
	const fs = await import("node:fs");
	return { writeProjectEnvFile: (file: string, content: string) => fs.writeFileSync(file, content) };
});

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerFigmaHandlers } from "../figma-handlers";

const C = IPC_CHANNELS;
const TOKEN = "figd_test_0000000000"; // pragma: allowlist secret
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
let dir: string;
const envFile = () => path.join(dir, ".workpilot", ".env");

beforeEach(() => {
	h.handlers.clear();
	dir = mkdtempSync(path.join(tmpdir(), "figma-channels-"));
	mkdirSync(path.join(dir, ".workpilot"));
	h.project = { path: dir, autoBuildPath: ".workpilot" };
	vi.stubEnv("FIGMA_ACCESS_TOKEN", "");
	registerFigmaHandlers();
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("figma token channels", () => {
	it("write the token into the project's .env, keep the other lines, and remove it on demand", async () => {
		await expect(call(C.FIGMA_TOKEN_STATUS, "p1")).resolves.toEqual({
			success: true,
			data: { configured: false, fromEnvironment: false },
		});
		writeFileSync(envFile(), "JIRA_URL=https://jira.example\n");
		await expect(call(C.FIGMA_SET_TOKEN, "p1", ` ${TOKEN} `)).resolves.toEqual({ success: true, data: true });
		expect(readFileSync(envFile(), "utf-8")).toBe(`JIRA_URL=https://jira.example\nFIGMA_ACCESS_TOKEN=${TOKEN}\n`);
		expect(h.ensureIgnored).toHaveBeenCalledWith(dir, ".workpilot");
		await expect(call(C.FIGMA_TOKEN_STATUS, "p1")).resolves.toEqual({
			success: true,
			data: { configured: true, fromEnvironment: false },
		});
		await expect(call(C.FIGMA_SET_TOKEN, "p1", "")).resolves.toEqual({ success: true, data: false });
		expect(readFileSync(envFile(), "utf-8")).toBe("JIRA_URL=https://jira.example\n");
		writeFileSync(envFile(), `FIGMA_ACCESS_TOKEN=${TOKEN}\n\n`);
		await call(C.FIGMA_SET_TOKEN, "p1", "");
		expect(readFileSync(envFile(), "utf-8")).toBe("");
	});

	it("count a token from the environment, and a .env it cannot read as none", async () => {
		vi.stubEnv("FIGMA_ACCESS_TOKEN", TOKEN);
		mkdirSync(envFile());
		await expect(call(C.FIGMA_TOKEN_STATUS, "p1")).resolves.toEqual({
			success: true,
			data: { configured: true, fromEnvironment: true },
		});
		h.project = { path: dir };
		vi.stubEnv("FIGMA_ACCESS_TOKEN", "");
		await expect(call(C.FIGMA_TOKEN_STATUS, "p1")).resolves.toEqual({
			success: true,
			data: { configured: false, fromEnvironment: false },
		});
	});

	it("refuse a value that is not a token, a project not initialized, or a file it cannot write", async () => {
		await expect(call(C.FIGMA_SET_TOKEN, "p1", "a b\nINJECTED=1")).resolves.toEqual({
			success: false,
			error: "invalid-token",
		});
		h.project = undefined;
		await expect(call(C.FIGMA_SET_TOKEN, "p1", TOKEN)).resolves.toEqual({ success: false, error: "not-initialized" });
		h.project = { path: dir, autoBuildPath: ".workpilot" };
		mkdirSync(envFile());
		await expect(call(C.FIGMA_SET_TOKEN, "p1", TOKEN)).resolves.toEqual({ success: false, error: "write-failed" });
	});
});
