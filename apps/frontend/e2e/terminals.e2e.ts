/**
 * The agent terminals, in the real built app (tests of the features older
 * than v1.5.0, lot E1): a real shell in the project, a terminal of its own
 * worktree on its own branch, and that worktree removed.
 *
 * Nothing is left out: the shells are the computer's, run by the main
 * process's pty.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { openPage } from "./app-pages";
import { type IsolatedApp, launchIsolatedApp, makeGitProject } from "./app-harness";
import { enterLocalMode, openProject } from "./local-project";

test.describe.configure({ mode: "serial" });

let ctx: IsolatedApp;
let projectDir: string;

function main(): Locator {
	return ctx.page.locator("main");
}

/** What the terminal at `index` shows, as xterm's rows hold it. */
function screen(index = 0): Locator {
	return main().locator(".xterm-rows").nth(index);
}

/** Types `command` in the terminal at `index`, as a person does, then Enter. */
async function run(command: string, index = 0): Promise<void> {
	await main().locator(".xterm").nth(index).click();
	await ctx.page.keyboard.type(command);
	await ctx.page.keyboard.press("Enter");
}

const git = (...args: string[]) => execFileSync("git", args, { cwd: projectDir, encoding: "utf-8" }).trim();

test.beforeAll(async () => {
	ctx = await launchIsolatedApp({ gitIdentity: { name: "E2E", email: "e2e@e2e.invalid" } });
	await enterLocalMode(ctx);
	projectDir = makeGitProject(ctx.root, "demo-shop");
	await openProject(ctx, projectDir);
	await openPage(ctx.page, "agents", "terminals");
});

test.afterAll(async () => {
	await ctx?.close();
});

test("a new terminal is a shell in the project", async () => {
	await main().getByRole("button", { name: "New Terminal" }).first().click();
	await expect(main().locator(".xterm")).toHaveCount(1);

	await run("echo e2e-$((6*7)) && pwd");
	await expect(screen()).toContainText("e2e-42", { timeout: 20_000 });
	await expect(screen()).toContainText(projectDir);
});

test("a terminal moves into a worktree of its own, on its own branch", async () => {
	await main().getByRole("button", { name: "Worktree", exact: true }).click();
	await ctx.page.getByRole("button", { name: "New Worktree" }).click();
	const dialog = ctx.page.getByRole("dialog");
	await dialog.getByLabel("Worktree Name").fill("Gift Cards");
	await expect(dialog.getByText("Creates branch: terminal/gift-cards")).toBeVisible();
	await dialog.getByRole("button", { name: "Create" }).click();
	await expect(dialog).toBeHidden({ timeout: 30_000 });

	const worktree = path.join(projectDir, ".workpilot", "worktrees", "terminal", "gift-cards");
	expect(existsSync(worktree)).toBe(true);
	expect(git("-C", worktree, "branch", "--show-current")).toBe("terminal/gift-cards");

	await run("pwd && git branch --show-current");
	await expect(screen()).toContainText(worktree, { timeout: 20_000 });
	await expect(screen()).toContainText("terminal/gift-cards");
});

test("a second terminal runs beside the first, then its worktree list removes that worktree", async () => {
	await main().getByRole("button", { name: "New Terminal" }).first().click();
	await expect(main().locator(".xterm")).toHaveCount(2);
	await expect(main().getByText("2 / 12 terminals")).toBeVisible();
	await run("echo second-$((40+2))", 1);
	await expect(screen(1)).toContainText("second-42", { timeout: 20_000 });

	// The second terminal, still in the project, lists the first one's worktree.
	await main().getByRole("button", { name: "Worktree", exact: true }).last().click();
	await expect(ctx.page.getByText("Terminal Worktrees")).toBeVisible();
	const listed = ctx.page.getByText("gift-cards", { exact: true }).last();
	await listed.hover();
	await ctx.page.getByRole("button", { name: "Delete", exact: true }).first().click({ force: true });
	await expect(ctx.page.getByText("Delete Worktree?")).toBeVisible();
	await ctx.page.getByRole("alertdialog").or(ctx.page.getByRole("dialog")).getByRole("button", { name: "Delete" }).click();

	const worktree = path.join(projectDir, ".workpilot", "worktrees", "terminal", "gift-cards");
	await expect.poll(() => existsSync(worktree), { timeout: 30_000 }).toBe(false);
	// The branch goes after the worktree folder, in a second git call: wait for it too.
	await expect.poll(() => git("branch", "--list", "terminal/gift-cards"), { timeout: 30_000 }).toBe("");
});

test("closing a terminal ends it, and the other stays", async () => {
	await ctx.page.keyboard.press("Escape");
	await main().getByTitle(/^Close \(/).last().click();
	await expect(main().locator(".xterm")).toHaveCount(1);
	await expect(main().getByText("1 / 12 terminals")).toBeVisible();
});
