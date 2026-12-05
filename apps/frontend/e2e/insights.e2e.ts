/**
 * Insights, the chat about the codebase, in the real built app (tests of the
 * features older than v1.5.0, lot E1).
 *
 * Only the model is left out. The app runs with the Ollama provider pointed
 * at `e2e/fake-backend/fake-ollama.ts`, so each question goes through the
 * real main process (`insights/insights-executor.ts`), the real runner
 * (`runners/insights_runner.py`) and the real local client with its tools:
 * when the model asks for a file, the backend reads it from the project and
 * sends it back. The tests write what the model answers.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { BACKEND_LOG_LINE, openBoard, openPage } from "./app-pages";
import { type IsolatedApp, launchIsolatedApp, makeGitProject } from "./app-harness";
import { type ChatRequest, type FakeOllama, startFakeOllama } from "./fake-backend/fake-ollama";
import { enterLocalMode, openProject } from "./local-project";

test.describe.configure({ mode: "serial" });

const QUESTION = "What does this project do?";
const FOLLOW_UP = "Which test runner does it use?";
const README = "# demo-shop\n\nA small online shop. Run the tests with `pytest -q`.\n";
const SUGGESTED = {
	title: "Add a CONTRIBUTING guide",
	description: "Explain how to run the tests and open a pull request.",
	metadata: { category: "documentation", complexity: "small", impact: "medium" },
};

let ctx: IsolatedApp;
let fake: FakeOllama;
let projectDir: string;

function main(): Locator {
	return ctx.page.locator("main");
}

async function ask(question: string): Promise<void> {
	const box = ctx.page.getByRole("textbox", { name: "Ask about your codebase..." });
	await box.fill(question);
	await box.press("Enter");
	await expect(main().getByText(question, { exact: true }).last()).toBeVisible();
}

/** The model reads the README through its tool, then answers from it. */
function readsTheReadmeThenAnswers(chat: ChatRequest) {
	if (chat.toolResults.length === 0) {
		return { toolCalls: [{ name: "read_file", arguments: { path: "README.md" } }] };
	}
	return [
		"It is a small online shop; its tests run with pytest.",
		`__TASK_SUGGESTION__:${JSON.stringify(SUGGESTED)}`,
	].join("\n");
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
	writeFileSync(path.join(projectDir, "README.md"), README);
	await openProject(ctx, projectDir);
	await openPage(ctx.page, "explore", "insights");
	await expect(main().getByText("Start a Conversation")).toBeVisible();
});

test.afterAll(async () => {
	await ctx?.close();
	await fake?.close();
});

test("a question is answered by the project's model, which reads the project's files with its tools", async () => {
	fake.chat = readsTheReadmeThenAnswers;

	await ask(QUESTION);

	await expect(main().getByText("It is a small online shop; its tests run with pytest.")).toBeVisible({
		timeout: 60_000,
	});
	await expect(main().getByText("1 tool used")).toBeVisible();
	// The backend's own log (the local client, the sandbox event, the markers) is not the answer.
	await expect(main().getByText(BACKEND_LOG_LINE)).toHaveCount(0);
	await expect(main().getByText(/Contexte envoyé|n'est pas un modèle local/)).toHaveCount(0);

	// The question went to the model with its read tools; the file came back read from disk.
	const [first, second] = fake.chats;
	expect(first.prompt).toBe(QUESTION);
	expect(first.tools).toEqual(expect.arrayContaining(["read_file", "search_files"]));
	expect(first.tools).not.toContain("write_file");
	expect(second.toolResults.join("\n")).toContain("A small online shop.");
});

test("the task the model suggests becomes a card of the board", async () => {
	await expect(main().getByText("Suggested Task")).toBeVisible();
	await expect(main().getByText(SUGGESTED.title)).toBeVisible();
	await expect(main().getByText(SUGGESTED.description)).toBeVisible();

	await main().getByRole("button", { name: "Create Task" }).click();
	await expect(main().getByText("Task Created")).toBeVisible();

	// On disk, as the board reads its cards.
	const specs = path.join(projectDir, ".workpilot", "specs");
	const [spec] = readdirSync(specs).filter((name) => !name.startsWith("."));
	const metadata = JSON.parse(readFileSync(path.join(specs, spec, "task_metadata.json"), "utf-8"));
	expect(metadata.sourceType).toBe("insights");
	expect(metadata.category).toBe("documentation");

	await openBoard(ctx.page);
	await expect(
		ctx.page.locator('[data-column-status="backlog"] [role="option"]', { hasText: SUGGESTED.title }),
	).toBeVisible();
	await openPage(ctx.page, "explore", "insights");
	await expect(main().getByText("Task Created")).toBeVisible();
});

test("a follow-up question goes with the conversation so far", async () => {
	fake.chat = () => "pytest, as the README says.";

	await ask(FOLLOW_UP);

	await expect(main().getByText("pytest, as the README says.")).toBeVisible({ timeout: 60_000 });
	// Answered once: a chat that only reads is not told to "act" for answering in words.
	await expect(main().getByText("pytest, as the README says.")).toHaveCount(1);
	const asked = fake.chats.filter((chat) => chat.prompt.includes(FOLLOW_UP));
	expect(asked).toHaveLength(1);
	const prompt = asked[0].prompt;
	expect(prompt).toContain(`User: ${QUESTION}`);
	expect(prompt).toContain("Assistant: It is a small online shop");
	expect(prompt.endsWith(`Current question: ${FOLLOW_UP}`)).toBe(true);
});

test("a new chat starts empty, and the earlier one comes back from the history", async () => {
	await main().getByRole("button", { name: "New Chat" }).click();
	await expect(main().getByText("Start a Conversation")).toBeVisible();
	await expect(main().getByText("pytest, as the README says.")).toHaveCount(0);

	// The history names the conversation by its first question.
	await main().getByText(QUESTION, { exact: true }).first().click();
	await expect(main().getByText("pytest, as the README says.")).toBeVisible();
	await expect(main().getByText("It is a small online shop; its tests run with pytest.")).toBeVisible();
});

test("when the model cannot answer, the chat says so, and the next question is answered", async () => {
	await main().getByRole("button", { name: "New Chat" }).click();
	fake.chat = () => ({ status: 503 });

	await ask("Is there a cart page?");

	// The chat stops waiting and shows the failure, not a made-up answer.
	await expect(main().getByText("Thinking...")).toBeHidden({ timeout: 60_000 });
	await expect(main().getByText(/Insights could not answer|Process exited with code 1/).first()).toBeVisible();

	fake.chat = () => "Yes: src/cart.py.";
	await ask("Is there a cart page, then?");
	await expect(main().getByText("Yes: src/cart.py.")).toBeVisible({ timeout: 60_000 });
});
