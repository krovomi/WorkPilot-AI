/**
 * Going to a page of the left menu, as a person does: the space of the rail,
 * then the entry of its panel (`sidebar/nav-model.ts` names both). Shared by
 * the specs that test what a page does once it is open; `menu-pages.e2e.ts`
 * opens them all.
 */
import { expect, type Page } from "@playwright/test";

/** The rail's space that holds an entry. */
export type Space =
	| "workspace"
	| "agents"
	| "development"
	| "explore"
	| "git-integrations"
	| "planning"
	| "toolbox";

/** Opens the entry `item` (`data-nav-item`) of the rail's space `space`. */
export async function openPage(page: Page, space: Space, item: string): Promise<void> {
	const button = page.locator(`nav button[data-space="${space}"]`);
	// Choosing the space on screen again folds its panel.
	if ((await button.getAttribute("aria-pressed")) !== "true") await button.click();
	await expect(button).toHaveAttribute("aria-pressed", "true");
	await page.locator(`[data-nav-item="${item}"]`).click();
	await expect(page.locator(`[data-nav-item="${item}"][aria-current="page"]`)).toBeVisible();
}

/** The Kanban board of the project on screen. */
export async function openBoard(page: Page): Promise<void> {
	await openPage(page, "workspace", "kanban");
	await expect(page.getByRole("button", { name: /^New Task$/ })).toBeVisible();
}

/** What the backend prints for its own log: never part of what the page shows. */
export const BACKEND_LOG_LINE = /\[LocalAgentClient\]|TASK_EVENT:|__TOOL_START__|__TASK_SUGGESTION__/;
