/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "../../../shared/i18n";
import type { Task } from "../../../shared/types";
import { TooltipProvider } from "../ui/tooltip";
import { TaskFiles } from "./TaskFiles";

const api = {
	getWorktreeStatus: vi.fn(),
	getWorktreeDiff: vi.fn(),
	listDirectory: vi.fn(),
	readFile: vi.fn(),
	worktreeOpenInIDE: vi.fn(),
};
Object.defineProperty(window, "electronAPI", { value: api, writable: true });

const WORKTREE = "/repo/.workpilot/worktrees/tasks/001-test";
const SPECS = "/repo/.workpilot/specs/001-test";

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "001-test",
		specId: "001-test",
		projectId: "proj-1",
		title: 'Créer un fichier test.txt et mettre "OK" dedans',
		description: "",
		status: "done",
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as Task;
}

function renderFiles(task: Task) {
	return render(
		<TooltipProvider>
			<TaskFiles task={task} />
		</TooltipProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	api.getWorktreeStatus.mockResolvedValue({
		success: true,
		data: { exists: true, worktreePath: WORKTREE },
	});
	api.listDirectory.mockResolvedValue({
		success: true,
		data: [
			{ name: "spec.md", path: `${SPECS}/spec.md`, isDirectory: false },
			{ name: "notes.txt", path: `${SPECS}/notes.txt`, isDirectory: false },
		],
	});
	api.readFile.mockResolvedValue({ success: true, data: "# Spec" });
});

describe("TaskFiles", () => {
	it("lists every file of the spec folder, and never the task's changes", async () => {
		// The files the task changed are in the « Changements » tab now.
		renderFiles(makeTask({ specsPath: SPECS }));

		expect(await screen.findByRole("option", { name: /spec\.md/ })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: /notes\.txt/ })).toBeInTheDocument();
		expect(api.getWorktreeDiff).not.toHaveBeenCalled();
		expect(api.getWorktreeStatus).not.toHaveBeenCalled();
	});

	it("shows a spec file's content when it is selected", async () => {
		renderFiles(makeTask({ specsPath: SPECS }));

		fireEvent.click(await screen.findByRole("option", { name: /spec\.md/ }));
		await waitFor(() =>
			expect(api.readFile).toHaveBeenCalledWith(`${SPECS}/spec.md`),
		);
		// spec.md reads as Markdown.
		expect(await screen.findByRole("heading", { name: "Spec" })).toBeInTheDocument();
	});

	it("keeps the user's pick when the auto-selected document answers late", async () => {
		let answer: ((value: { success: boolean; data: string }) => void) | undefined;
		api.readFile.mockImplementation((path: string) =>
			path.endsWith("notes.txt")
				? Promise.resolve({ success: true, data: "my notes" })
				: new Promise((resolve) => {
						answer = resolve;
					}),
		);
		renderFiles(makeTask({ specsPath: SPECS }));

		await waitFor(() => expect(api.readFile).toHaveBeenCalledWith(`${SPECS}/spec.md`));
		fireEvent.click(screen.getByRole("option", { name: /notes\.txt/ }));
		expect(await screen.findByText("my notes")).toBeInTheDocument();

		answer?.({ success: true, data: "# Spec" });
		await waitFor(() => expect(screen.getByText("my notes")).toBeInTheDocument());
		expect(screen.queryByRole("heading", { name: "Spec" })).not.toBeInTheDocument();
		expect(screen.getByRole("option", { name: /notes\.txt/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	it("says there is nothing without a spec folder", async () => {
		renderFiles(makeTask({ specsPath: undefined }));

		expect(await screen.findByText(/Aucun fichier trouvé|No files found/)).toBeInTheDocument();
		expect(api.listDirectory).not.toHaveBeenCalled();
	});
});
