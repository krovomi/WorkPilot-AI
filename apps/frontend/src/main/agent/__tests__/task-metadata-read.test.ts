// @vitest-environment node
/**
 * readTaskMetadataFor reads task_metadata.json where the backend reads it,
 * on a real temporary folder; buildTaskProviderEnv asks the credential
 * manager by default.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	projects: [] as Array<Record<string, unknown>>,
	warnings: [] as unknown[][],
	providerEnv: {} as Record<string, Record<string, string>>,
}));

vi.mock("../../services/credential-manager", () => ({
	credentialManager: { getEnvironmentVariables: (provider: string) => h.providerEnv[provider] ?? {} },
}));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => h.projects } }));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => ({}) }));
vi.mock("../../app-logger", () => ({
	appLog: { warn: (...args: unknown[]) => h.warnings.push(args), info: () => undefined },
}));
vi.mock("../../ai-accounts/pinned-account-env", () => ({ applyPinnedAccount: () => false }));
vi.mock("../../ai-accounts/login-accounts", () => ({ applyPinnedLogin: () => false }));

import { buildTaskProviderEnv, readTaskMetadataFor } from "../task-provider-env";

let root: string;

function writeMetadata(dir: string, content: string) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "task_metadata.json"), content);
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "task-metadata-"));
	h.projects = [];
	h.warnings = [];
	h.providerEnv = {};
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("readTaskMetadataFor", () => {
	it("reads the spec folder the caller names", () => {
		const specDir = path.join(root, "spec");
		writeMetadata(specDir, JSON.stringify({ provider: "openai" }));
		expect(readTaskMetadataFor({ projectPath: root, specDir })).toEqual({ provider: "openai" });
	});

	it("finds the spec under the project's own data folder", () => {
		h.projects = [{ path: root, autoBuildPath: ".custom" }];
		writeMetadata(path.join(root, ".custom", "specs", "001-login"), JSON.stringify({ provider: "mistral" }));
		expect(readTaskMetadataFor({ projectPath: root, specId: "001-login" })).toEqual({ provider: "mistral" });
	});

	it("falls back to .workpilot for a project it does not know", () => {
		writeMetadata(path.join(root, ".workpilot", "specs", "001-login"), JSON.stringify({ provider: "ollama" }));
		expect(readTaskMetadataFor({ projectPath: root, specId: "001-login" })).toEqual({ provider: "ollama" });
	});

	it("skips an unreadable file for the next candidate, with a warning", () => {
		const specDir = path.join(root, "broken");
		writeMetadata(specDir, "{ not json");
		writeMetadata(path.join(root, ".workpilot", "specs", "001"), JSON.stringify({ provider: "openai" }));
		expect(readTaskMetadataFor({ projectPath: root, specDir, specId: "001" })).toEqual({ provider: "openai" });
		expect(String(h.warnings[0][0])).toMatch(/^\[TaskProviderEnv\] unreadable .*task_metadata\.json:$/);
	});

	it("answers undefined when no candidate has a metadata file", () => {
		expect(readTaskMetadataFor({ projectPath: root, specId: "missing" })).toBeUndefined();
		expect(readTaskMetadataFor({ projectPath: root })).toBeUndefined();
	});
});

describe("buildTaskProviderEnv", () => {
	it("reads each provider's credentials from the credential manager by default", () => {
		h.providerEnv = { openai: { OPENAI_API_KEY: "sk-test-0000" } };
		expect(
			buildTaskProviderEnv({ providers: ["claude", "openai"], startProvider: "openai", usesClaude: true }),
		).toEqual({ OPENAI_API_KEY: "sk-test-0000", SELECTED_LLM_PROVIDER: "openai" });
	});
});
