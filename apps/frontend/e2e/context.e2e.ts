/**
 * The project's context, in the real built app (tests of the features older
 * than v1.5.0, lot E1): the project analysed into its services, and what the
 * builds learned, read and searched in the shared brain.
 *
 * Nothing is left out: the real project index runner reads the project, and
 * the app's local backend reads the brain (a vault of this run only, filled
 * here by the backend's own `brain.project_memory`, as a build fills it).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { isWindows } from "../src/main/platform";
import { openPage } from "./app-pages";
import { type IsolatedApp, launchIsolatedApp, makeGitProject, withoutCredentials } from "./app-harness";
import { enterLocalMode, openProject } from "./local-project";

test.describe.configure({ mode: "serial" });

const REPO = path.resolve(import.meta.dirname, "..", "..", "..");
const BACKEND = path.join(REPO, "apps", "backend");

let ctx: IsolatedApp;
let projectDir: string;
let brainDir: string;

function main(): Locator {
	return ctx.page.locator("main");
}

/** What two builds would have learned, written by the backend itself. */
function seedBrain(): void {
	const script = [
		"import sys",
		"from brain.project_memory import ProjectMemory",
		"memory = ProjectMemory(project_dir=sys.argv[1])",
		"assert memory.record_gotcha('The cart total is rounded twice', solution='Round once, in cart.js')",
		"assert memory.record_pattern('Every route answers JSON errors')",
	].join("\n");
	const python = isWindows()
		? path.join(BACKEND, ".venv", "Scripts", "python.exe")
		: path.join(BACKEND, ".venv", "bin", "python");
	execFileSync(python, ["-c", script, projectDir], {
		cwd: BACKEND,
		env: { ...withoutCredentials(process.env), PYTHONPATH: BACKEND, WORKPILOT_BRAIN_DIR: brainDir },
		stdio: ["ignore", "ignore", "inherit"],
	});
}

test.beforeAll(async () => {
	// The app's own temp root is made by the launch; the vault must be named before it.
	brainDir = mkdtempSync(path.join(tmpdir(), "workpilot-e2e-brain-"));
	ctx = await launchIsolatedApp({
		env: { WORKPILOT_BRAIN_DIR: brainDir },
		gitIdentity: { name: "E2E", email: "e2e@e2e.invalid" },
	});
	await enterLocalMode(ctx);
	projectDir = makeGitProject(ctx.root, "demo-shop");
	writeFileSync(
		path.join(projectDir, "package.json"),
		JSON.stringify({ name: "demo-shop", scripts: { start: "node src/index.js" }, dependencies: { express: "^5.0.0" } }),
	);
	mkdirSync(path.join(projectDir, "src"));
	writeFileSync(path.join(projectDir, "src", "index.js"), "const express = require('express');\nexpress().listen(3000);\n");
	await openProject(ctx, projectDir);
	seedBrain();
	await openPage(ctx.page, "explore", "context");
});

test.afterAll(async () => {
	await ctx?.close();
	rmSync(brainDir, { recursive: true, force: true });
});

test("the project is analysed into its services", async () => {
	await expect(main().getByText("No Project Index Found")).toBeVisible({ timeout: 30_000 });
	await main().getByRole("button", { name: "Analyze Project" }).click();

	await expect(main().getByText("Services", { exact: true })).toBeVisible({ timeout: 90_000 });
	await expect(main().getByText(/express/i).first()).toBeVisible();
});

test("what the builds learned is listed and searched", async () => {
	await main().getByRole("tab", { name: "Memories" }).or(main().getByRole("button", { name: "Memories" })).first().click();
	await expect(main().getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
	await expect(main().getByText("The cart total is rounded twice").first()).toBeVisible();
	await expect(main().getByText("Every route answers JSON errors").first()).toBeVisible();

	await main().getByPlaceholder("Search memories...").fill("rounded cart");
	await main().getByRole("button", { name: "Search", exact: true }).click();
	await expect(main().getByText(/\d+ results? found/)).toBeVisible({ timeout: 30_000 });
	await expect(main().locator("pre", { hasText: "The cart total is rounded twice" })).toBeVisible();
});
