/** @vitest-environment jsdom */
/**
 * BrainTaskCard, the rest: nothing asked without a project or a spec, a build
 * not merged yet with its verdicts, the brain's error, a refresh, a rejected
 * rule, a task note with nothing learned yet, and a note of a kind the card
 * has no label for.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";

const store = vi.hoisted(() => ({
	byTask: {} as Record<string, unknown>,
	loadTask: vi.fn(),
	clearTask: vi.fn(),
	setInstructionStatus: vi.fn(),
}));

vi.mock("../../../stores/brain-store", () => ({
	useBrainStore: (select: (s: unknown) => unknown) => select(store),
}));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { BrainTaskCard } from "../BrainTaskCard";

const task = { id: "t1", specId: "001-auth" } as unknown as Task;
const args = { taskId: "t1", projectDir: "/p", specId: "001-auth" };

const note = (title: string, extra: Record<string, unknown> = {}) => ({
	path: `knowledge/${title}.md`,
	absPath: `/brain/knowledge/${title}.md`,
	title,
	kind: "knowledge",
	status: null,
	agents: [],
	updated: "",
	...extra,
});

function learning(over: Record<string, unknown> = {}, error: string | null = null) {
	store.byTask = {
		t1: {
			error,
			learning: {
				active: true,
				task: "shop/001-auth",
				build: { ...note("Auth"), kind: "build", status: "built", qa: false, tests: true },
				notes: [],
				proposals: [],
				...over,
			},
		},
	};
}

beforeEach(() => {
	store.byTask = {};
	store.loadTask.mockReset();
	store.clearTask.mockReset();
	store.setInstructionStatus.mockReset();
});
afterEach(cleanup);

describe("BrainTaskCard", () => {
	it.each([
		["a project", { projectPath: undefined, task }],
		["a spec", { projectPath: "/p", task: { id: "t1" } as Task }],
	])("asks the brain nothing without %s", (_label, props) => {
		render(<BrainTaskCard {...props} />);
		expect(store.loadTask).not.toHaveBeenCalled();
	});

	it("shows a build not merged yet with its verdicts, and the brain's error, and reads it again", () => {
		learning({}, "vault locked");
		render(<BrainTaskCard task={task} projectPath="/p" />);
		expect(screen.getByText("built")).toBeInTheDocument();
		expect(screen.getByText(/QA: rejected/)).toBeInTheDocument();
		expect(screen.getByText(/Tests: green/)).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("The brain could not be read: vault locked");
		store.loadTask.mockClear();
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(store.loadTask).toHaveBeenCalledWith(args);
	});

	it("shows the task note with nothing learned yet, and rejects a proposed rule", () => {
		learning({ build: { ...note("Auth"), kind: "build", status: "merged", qa: true, tests: false }, proposals: [note("Use RS256", { path: "instructions/rs256.md", kind: "instruction" })] });
		render(<BrainTaskCard task={task} projectPath="/p" />);
		expect(screen.getByText(/Tests: red/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Details" }));
		expect(screen.getByText("No agent has written to the brain during this task yet.")).toBeInTheDocument();
		// A task note is neither a rule nor knowledge.
		expect(screen.getByText("note")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Reject" }));
		expect(store.setInstructionStatus).toHaveBeenCalledWith(args, "instructions/rs256.md", "retired");
		fireEvent.click(screen.getByRole("button", { name: "Hide" }));
		expect(screen.queryByText("Use RS256")).toBeNull();
	});

	it("shows what was learned without a task note", () => {
		learning({ build: null, notes: [note("Key rotation")] });
		render(<BrainTaskCard task={task} projectPath="/p" />);
		expect(screen.queryByText(/QA:/)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Details" }));
		expect(screen.queryByText("Task note")).toBeNull();
		expect(screen.getByText("Key rotation")).toBeInTheDocument();
	});
});
