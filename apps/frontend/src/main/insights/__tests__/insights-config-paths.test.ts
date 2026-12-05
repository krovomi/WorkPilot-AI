// @vitest-environment node
/**
 * InsightsConfig: which Python runs the insights runner, and which backend
 * folder holds it, checked on real folders.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ effective: "", configuredPython: "python3" }));

vi.mock("../../python-detector", () => ({
	getValidatedPythonPath: (p: string) => `validated:${p}`,
}));
vi.mock("../../python-env-manager", () => ({
	getConfiguredPythonPath: () => h.configuredPython,
	pythonEnvManager: { getPythonEnv: () => ({}) },
}));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => h.effective }));
vi.mock("../../rate-limit-detector", () => ({ getBestAvailableProfileEnv: () => ({ env: {} }) }));
vi.mock("../../services/page-llm-config", () => ({ getPageProviderEnv: () => ({}) }));
vi.mock("../../services/profile", () => ({ getAPIProfileEnv: () => Promise.resolve({}) }));
vi.mock("../../source-env", () => ({ loadBackendEnv: () => ({}) }));

import { InsightsConfig } from "../config";

let root: string;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "insights-config-"));
	h.effective = path.join(root, "effective");
	h.configuredPython = "/venv/bin/python";
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("getPythonPath", () => {
	it("uses the configured interpreter once validated, else the app's", () => {
		const config = new InsightsConfig();
		expect(config.getPythonPath()).toBe("/venv/bin/python");
		config.configure("/usr/bin/python3");
		expect(config.getPythonPath()).toBe("validated:/usr/bin/python3");
	});
});

describe("getAutoBuildSourcePath", () => {
	it("uses the configured folder while it exists", () => {
		const config = new InsightsConfig();
		const configured = path.join(root, "configured");
		mkdirSync(configured);
		config.configure(undefined, configured);
		expect(config.getAutoBuildSourcePath()).toBe(configured);
	});

	it("falls back to the app's backend when it holds the spec runner", () => {
		mkdirSync(path.join(h.effective, "runners"), { recursive: true });
		writeFileSync(path.join(h.effective, "runners", "spec_runner.py"), "");
		const config = new InsightsConfig();
		config.configure(undefined, path.join(root, "gone"));
		expect(config.getAutoBuildSourcePath()).toBe(h.effective);
	});

	it("has none when the app's backend has no spec runner", () => {
		mkdirSync(h.effective);
		const config = new InsightsConfig();
		expect(config.getAutoBuildSourcePath()).toBeNull();
		expect(config.loadAutoBuildEnv()).toEqual({});
	});
});
