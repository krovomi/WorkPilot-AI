/**
 * The first tasks of the onboarding package: each one says where it lives,
 * why it is a good start and how hard it is, in the app's language, and the
 * category chips narrow the list.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { OnboardingFirstTask, OnboardingPackage } from "../../../../preload/api/modules/onboarding-agent-api";
import i18n from "../../../../shared/i18n";
import { useOnboardingAgentStore } from "../../../stores/onboarding-agent-store";
import { FirstTasksPanel } from "../FirstTasksPanel";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`onboardingAgent:${key}`, options);

const TESTS_TASK: OnboardingFirstTask = {
	title: "Add a first test for cart.ts",
	file_path: "src/cart.ts",
	line: 1,
	source_comment: "120 lines, no test file matching its name",
	category: "tests",
	difficulty: "easy",
	why: "Reading a file closely enough to test it is the fastest way to learn it.",
	title_i18n: { key: "generated.firstTask.tests.title", params: { file: "cart.ts" }, fallback: "Add a first test for cart.ts" },
	source_comment_i18n: { key: "generated.firstTask.tests.comment", params: { lines: 120 }, fallback: "" },
	why_i18n: { key: "generated.firstTask.tests.why", params: {}, fallback: "" },
};

const TODO_TASK: OnboardingFirstTask = {
	title: "TODO: handle refunds",
	file_path: "src/payments.ts",
	line: 42,
	source_comment: "",
	category: "todo",
	difficulty: "medium",
	why: "",
};

function load(firstTasks: OnboardingFirstTask[] | null) {
	act(() => {
		useOnboardingAgentStore.setState({
			pkg: firstTasks === null ? null : ({ first_tasks: firstTasks } as unknown as OnboardingPackage),
		});
	});
}

beforeEach(async () => {
	await i18n.changeLanguage("en");
});

describe("FirstTasksPanel", () => {
	it("shows nothing before a package exists, then says when no task was found", () => {
		load(null);
		const { container } = render(<FirstTasksPanel />);
		expect(container).toBeEmptyDOMElement();
		load([]);
		expect(screen.getByText(tr("emptyFirstTasks"))).toBeInTheDocument();
	});

	it("lists each task with its place, its reason and its level, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		load([TESTS_TASK, TODO_TASK]);
		render(<FirstTasksPanel />);
		expect(screen.getByText(tr("firstTasksIntro"))).toBeInTheDocument();
		expect(screen.getByText(tr("generated.firstTask.tests.title", { file: "cart.ts" }))).toBeInTheDocument();
		expect(screen.getByText(tr("generated.firstTask.tests.comment", { lines: 120 }))).toBeInTheDocument();
		expect(screen.getByText(tr("generated.firstTask.tests.why"))).toBeInTheDocument();
		expect(screen.queryByText(TESTS_TASK.why)).toBeNull();
		// A task on line 1 names only its file; another names its line too.
		expect(screen.getByText("src/cart.ts")).toBeInTheDocument();
		expect(screen.getByText("src/payments.ts:42")).toBeInTheDocument();
		// A task found without a translation keeps the text it was found with.
		expect(screen.getByText("TODO: handle refunds")).toBeInTheDocument();
		expect(screen.getByText(tr("difficulty.easy"))).toBeInTheDocument();
		expect(screen.getByText(tr("difficulty.medium"))).toBeInTheDocument();
	});

	it("narrows the list to one category, then shows them all again", () => {
		load([TESTS_TASK, TODO_TASK]);
		render(<FirstTasksPanel />);
		const all = screen.getByRole("button", { name: tr("filters.all", { count: 2 }) });
		expect(all).toHaveClass("bg-accent");

		fireEvent.click(screen.getByRole("button", { name: tr("taskCategories.todo") }));
		expect(screen.getByRole("button", { name: tr("taskCategories.todo") })).toHaveClass("bg-accent");
		expect(all).not.toHaveClass("bg-accent");
		expect(screen.queryByText("src/cart.ts")).toBeNull();
		expect(screen.getByText("src/payments.ts:42")).toBeInTheDocument();

		fireEvent.click(all);
		expect(screen.getByText("src/cart.ts")).toBeInTheDocument();
	});
});
