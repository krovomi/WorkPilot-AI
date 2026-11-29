/**
 * The Changelog, in the real built app (tests of the features older than
 * v1.5.0, lot E1): release notes written from the board's done cards, then
 * kept on a review card's branch.
 *
 * Only the model is left out: the app runs with the Ollama provider pointed
 * at `e2e/fake-backend/fake-ollama.ts`, and the changelog is asked of the
 * provider the person chose, as every other view asks it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { openBoard, openPage } from "./app-pages";
import { answerNextFolderPicker, type IsolatedApp, launchIsolatedApp, makeGitProject } from "./app-harness";
import { type FakeOllama, startFakeOllama } from "./fake-backend/fake-ollama";
import { enterLocalMode } from "./local-project";

test.describe.configure({ mode: "serial" });

const CARDS = [
	{ dir: "001-guest-checkout", title: "Guest checkout", spec: "# Guest checkout\n\nCustomers pay without an account." },
	{ dir: "002-order-history", title: "Order history", spec: "# Order history\n\nCustomers see their past orders." },
];
const NOTES = "## [1.1.0] - 2026-11-29\n\n### Added\n\n- Guest checkout: pay without an account.\n- Order history.";

let ctx: IsolatedApp;
let fake: FakeOllama;
let projectDir: string;

function main(): Locator {
	return ctx.page.locator("main");
}

function seedDoneCard(card: (typeof CARDS)[number]): void {
	const dir = path.join(projectDir, ".workpilot", "specs", card.dir);
	mkdirSync(dir, { recursive: true });
	const at = new Date(Date.now() - 86_400_000).toISOString();
	const write = (name: string, value: unknown) =>
		writeFileSync(path.join(dir, name), typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
	write("spec.md", card.spec);
	write("requirements.json", { task_description: card.spec, display_title: card.title });
	write("implementation_plan.json", {
		feature: card.title,
		workflow_type: "new_feature",
		status: "done",
		created_at: at,
		updated_at: at,
		phases: [{ id: "phase-1", name: "Build", subtasks: [{ id: "1.1", description: card.title, status: "completed" }] }],
	});
	write("task_metadata.json", { sourceType: "manual" });
}

test.beforeAll(async () => {
	fake = await startFakeOllama();
	ctx = await launchIsolatedApp({
		settings: { selectedProvider: "ollama", globalOllamaApiUrl: fake.url },
		env: { OLLAMA_BASE_URL: fake.url },
		gitIdentity: { name: "E2E", email: "e2e@e2e.invalid" },
	});
	await enterLocalMode(ctx);
	projectDir = makeGitProject(ctx.root, "demo-shop");
	for (const card of CARDS) seedDoneCard(card);
	// Already initialized, as the backend leaves a project whose cards are done.
	await answerNextFolderPicker(ctx.app, projectDir);
	await ctx.page.getByRole("button", { name: /Open existing project/ }).first().click();
	await ctx.page.getByRole("button", { name: "Open existing project folder" }).click();
	await expect(ctx.page.getByRole("button", { name: /^New Task$/ })).toBeEnabled({ timeout: 30_000 });
	await openPage(ctx.page, "planning", "changelog");
});

test.afterAll(async () => {
	await ctx?.close();
	await fake?.close();
});

test("the done cards are written up by the chosen provider's model", async () => {
	fake.chat = () => NOTES;
	for (const card of CARDS) await expect(main().getByText(card.title).first()).toBeVisible();
	await main().getByRole("button", { name: "Select All" }).click();
	await main().getByRole("button", { name: "Next" }).click();
	await main().getByRole("button", { name: "Generate Changelog" }).click();

	await expect(main().getByText("Guest checkout: pay without an account.")).toBeVisible({ timeout: 60_000 });
	// The model was given the cards' specs, not their folder names only.
	const asked = fake.chats.at(-1);
	expect(asked?.prompt).toContain("Customers pay without an account.");
	expect(asked?.prompt).toContain("Customers see their past orders.");
	// It may read the project; it may not change it.
	expect(asked?.tools ?? []).not.toContain("write_file");
	expect(asked?.tools ?? []).not.toContain("run_command");
});

test("saving keeps the notes in CHANGELOG.md on a review card's branch", async () => {
	await main().getByRole("button", { name: "Save to CHANGELOG.md" }).click();
	await expect(main().getByText("Changelog Saved!")).toBeVisible({ timeout: 30_000 });
	// Never written in the project folder itself: in the card's worktree, committed there.
	expect(existsSync(path.join(projectDir, "CHANGELOG.md"))).toBe(false);
	const worktrees = path.join(projectDir, ".workpilot", "worktrees", "tasks");
	const written = readdirSync(worktrees)
		.map((name) => path.join(worktrees, name, "CHANGELOG.md"))
		.filter((file) => existsSync(file));
	expect(written).toHaveLength(1);
	expect(readFileSync(written[0], "utf-8")).toContain("Guest checkout: pay without an account.");

	await main().getByRole("button", { name: "Done" }).click();
	await openBoard(ctx.page);
	await expect(
		ctx.page.locator('[data-column-status="human_review"] [role="option"]', { hasText: "Changelog update" }),
	).toBeVisible({ timeout: 30_000 });
});
