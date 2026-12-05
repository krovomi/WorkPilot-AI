/**
 * GitHub and GitLab issues, in the real built app (tests of the features
 * older than v1.5.0, lot E1): the project's issues listed, one read with its
 * comment, and turned into a card of the board.
 *
 * Only the forges are left out: the app's main process calls the real hosts
 * through the proxy of `tests/server_e2e/fake_forge.py` (two issues on each
 * forge, `e2e/fake-backend/forges.ts`), as a computer behind a company proxy
 * does. The token in the project's `.env` is checked to reach the forge, and
 * nothing is written on it.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { openBoard, openPage } from "./app-pages";
import { type IsolatedApp, launchIsolatedApp, makeGitProject } from "./app-harness";
import { type FakeForges, startFakeForges } from "./fake-backend/forges";
import { enterLocalMode, openInitializedProject } from "./local-project";

test.describe.configure({ mode: "serial" });

// Drawn for the run: a token the fake forges recognize by its hash only.
const GITHUB_TOKEN = `ghp_e2e${Date.now()}`;
const GITLAB_TOKEN = `glpat-e2e${Date.now()}`;

let ctx: IsolatedApp;
let forges: FakeForges;
let projectDir: string;

function main(): Locator {
	return ctx.page.locator("main");
}

const tag = (token: string) => createHash("sha256").update(token).digest("hex").slice(0, 16);

function specsMetadata(): Array<Record<string, unknown>> {
	const specs = path.join(projectDir, ".workpilot", "specs");
	return readdirSync(specs)
		.filter((name) => !name.startsWith("."))
		.map((name) => JSON.parse(readFileSync(path.join(specs, name, "task_metadata.json"), "utf-8")));
}

test.beforeAll(async () => {
	forges = await startFakeForges();
	ctx = await launchIsolatedApp({ env: forges.env(), gitIdentity: { name: "E2E", email: "e2e@e2e.invalid" } });
	await enterLocalMode(ctx);
	projectDir = makeGitProject(ctx.root, "team-site");
	mkdirSync(path.join(projectDir, ".workpilot", "specs"), { recursive: true });
	writeFileSync(
		path.join(projectDir, ".workpilot", ".env"),
		[
			"GITHUB_ENABLED=true",
			`GITHUB_TOKEN=${GITHUB_TOKEN}`,
			`GITHUB_REPO=${forges.githubRepo}`,
			"GITLAB_ENABLED=true",
			`GITLAB_INSTANCE_URL=https://${forges.gitlabHost}`,
			`GITLAB_TOKEN=${GITLAB_TOKEN}`,
			`GITLAB_PROJECT=${forges.gitlabProject}`,
			"",
		].join("\n"),
		{ mode: 0o600 },
	);
	await openInitializedProject(ctx, projectDir);
});

test.afterAll(async () => {
	await ctx?.close();
	await forges?.close();
});

test("the GitHub issues are listed, and one opens with its comment", async () => {
	await openPage(ctx.page, "git-integrations", "github-issues");
	await expect(main().getByText("The onboarding guide is missing").first()).toBeVisible({ timeout: 30_000 });
	await expect(main().getByText("Greeting fails for an empty team").first()).toBeVisible();

	await main().getByText("The onboarding guide is missing").first().click();
	await expect(main().getByText("New teammates have nothing to read on their first day.")).toBeVisible();
	await expect(main().getByText("docs", { exact: true }).first()).toBeVisible();

	// The project's calls (the app also checks a CLI's releases, without a token).
	const asked = (await forges.calls()).filter(
		(call) => call.host === "api.github.com" && !call.path.startsWith("/repos/github/"),
	);
	expect(asked.map((call) => call.path)).toContain(`/repos/${forges.githubRepo}/issues`);
	// Reads only: GETs, and the GraphQL queries (a POST that changes nothing).
	expect(asked.filter((call) => call.method !== "GET" && call.path !== "/graphql")).toEqual([]);
	expect(asked.every((call) => call.token === tag(GITHUB_TOKEN))).toBe(true);
});

test("a GitHub issue becomes a card of the board, with its comment", async () => {
	await main().getByRole("button", { name: "Create Task", exact: true }).last().click();
	const dialog = ctx.page.getByRole("dialog");
	await expect(dialog.getByText("A short page in docs/ would already help.")).toBeVisible();
	await dialog.getByRole("button", { name: "Create Task" }).click();
	await expect(dialog.getByText("Task created! View it in your Kanban board.")).toBeVisible({ timeout: 30_000 });
	await dialog.getByRole("button", { name: "Done" }).click();
	await expect(main().getByText("Task Linked")).toBeVisible();

	const [metadata] = specsMetadata();
	expect(metadata).toMatchObject({ sourceType: "github", githubIssueNumber: 7 });
	const specs = path.join(projectDir, ".workpilot", "specs");
	const [spec] = readdirSync(specs).filter((name) => !name.startsWith("."));
	const requirements = JSON.parse(readFileSync(path.join(specs, spec, "requirements.json"), "utf-8"));
	expect(requirements.task_description).toContain("A short page in docs/ would already help.");
	await openBoard(ctx.page);
	await expect(
		ctx.page.locator('[data-column-status="backlog"] [role="option"]', { hasText: "The onboarding guide is missing" }),
	).toBeVisible();
});

test("the GitLab issues are listed, and one becomes a card of the board", async () => {
	await openPage(ctx.page, "git-integrations", "gitlab-issues");
	await expect(main().getByText("Write the release checklist").first()).toBeVisible({ timeout: 30_000 });
	await main().getByText("Write the release checklist").first().click();
	await main().getByRole("button", { name: "Create Task", exact: true }).last().click();
	const dialog = ctx.page.getByRole("dialog");
	await dialog.getByRole("button", { name: "Create Task" }).click();
	await dialog.getByRole("button", { name: "Done" }).click({ timeout: 30_000 });

	expect(specsMetadata().map((m) => m.sourceType).sort()).toEqual(["github", "gitlab"]);
	const asked = (await forges.calls()).filter((call) => call.host === forges.gitlabHost);
	expect(asked.length).toBeGreaterThan(0);
	expect(asked.every((call) => call.token === tag(GITLAB_TOKEN))).toBe(true);
	await openBoard(ctx.page);
	await expect(
		ctx.page.locator('[data-column-status="backlog"] [role="option"]', { hasText: "Write the release checklist" }),
	).toBeVisible();
});
