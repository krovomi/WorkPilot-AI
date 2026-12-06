/**
 * @vitest-environment jsdom
 */
/**
 * The « Documents de travail » part of the tab: every file of the spec folder
 * (subfolders included), named and grouped, readable with the raw text one
 * click away; files that are not text are named, never shown as garbage.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task } from "../../../../shared/types";
import { TooltipProvider } from "../../ui/tooltip";
import { TaskFiles } from "../TaskFiles";

const SPECS = "/repo/.workpilot/specs/001-test";

const api = {
	getWorktreeStatus: vi.fn(),
	getWorktreeDiff: vi.fn(),
	worktreeReadFile: vi.fn(),
	listDirectory: vi.fn(),
	readFile: vi.fn(),
	worktreeOpenInIDE: vi.fn(),
};
const savedApi = globalThis.electronAPI;

type Node = { name: string; path: string; isDirectory: boolean };

/** A spec folder: path → entries; a missing folder fails to list. */
function withFolders(folders: Record<string, Node[]>) {
	api.listDirectory.mockImplementation(async (dir: string) =>
		folders[dir]
			? { success: true, data: folders[dir] }
			: { success: false, error: "EACCES" },
	);
}

function fileNode(dir: string, name: string): Node {
	return { name, path: `${dir}/${name}`, isDirectory: false };
}

function dirNode(dir: string, name: string): Node {
	return { name, path: `${dir}/${name}`, isDirectory: true };
}

const PLAN = JSON.stringify({
	feature: "Export CSV",
	phases: [
		{
			name: "Build",
			subtasks: [{ id: "1", description: "Create the use case", status: "completed" }],
		},
	],
});

function renderDocs(task: Partial<Task> = {}) {
	return render(
		<TooltipProvider>
			<TaskFiles
				task={
					{
						id: "001-test",
						specId: "001-test",
						projectId: "proj-1",
						title: "Test",
						status: "in_progress",
						subtasks: [],
						specsPath: SPECS,
						...task,
					} as Task
				}
				projectPath="/repo"
			/>
		</TooltipProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: false } });
	api.getWorktreeDiff.mockResolvedValue({ success: true, data: { files: [], summary: "" } });
	api.readFile.mockImplementation(async (path: string) =>
		path.endsWith("implementation_plan.json")
			? { success: true, data: PLAN }
			: path.endsWith(".md")
				? { success: true, data: "# Notes\n\nHello" }
				: { success: true, data: "plain text" },
	);
});
afterEach(() => {
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = savedApi;
});

describe("TaskFiles working documents", () => {
	it("names and groups the documents, shows the plan readable, and keeps the mode", async () => {
		withFolders({
			[SPECS]: [
				dirNode(SPECS, "workflow"),
				fileNode(SPECS, "implementation_plan.json"),
				fileNode(SPECS, "requirements.json"),
				fileNode(SPECS, "spec.md"),
				fileNode(SPECS, "CLAUDE_NOTES.md"),
				fileNode(SPECS, ".session.json"),
			],
			[`${SPECS}/workflow`]: [fileNode(`${SPECS}/workflow`, "plan.md")],
		});
		renderDocs();

		// The tab's own name.
		expect(await screen.findByRole("listbox", { name: "Working docs" })).toBeInTheDocument();
		expect(screen.getByText("What the task must do")).toBeInTheDocument();
		expect(screen.getByText("How the agent goes about it")).toBeInTheDocument();
		expect(screen.getByText("Reports and other files")).toBeInTheDocument();
		const request = await screen.findByRole("option", { name: /The request/ });
		expect(request).toHaveTextContent("Title, description, acceptance criteria");
		expect(request).toHaveTextContent("requirements.json");
		// Any provider's note, and a subfolder's, keep their file name.
		expect(screen.getByRole("option", { name: /CLAUDE_NOTES\.md/ })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: /workflow\/plan\.md/ })).toBeInTheDocument();
		// Hidden files are the pipeline's own state.
		expect(screen.queryByRole("option", { name: /session/ })).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("option", { name: /The plan/ }));
		expect(await screen.findByText("Phase 1 · Build")).toBeInTheDocument();
		// The header names the document and its file.
		expect(screen.getAllByText("implementation_plan.json").length).toBeGreaterThan(1);

		fireEvent.click(screen.getByRole("button", { name: "Raw" }));
		expect(screen.getByRole("button", { name: "Raw" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await waitFor(() =>
			expect(document.querySelector("pre")?.textContent).toContain('"feature": "Export CSV"'),
		);

		// The mode is kept from one document to the next.
		fireEvent.click(screen.getByRole("option", { name: /CLAUDE_NOTES\.md/ }));
		expect(await screen.findByText(/# Notes/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Readable" }));
		expect(await screen.findByRole("heading", { name: "Notes" })).toBeInTheDocument();

		// A text file has no readable form: no switch.
		withFolders({ [SPECS]: [fileNode(SPECS, "run.log")] });
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		fireEvent.click(await screen.findByRole("option", { name: /run\.log/ }));
		expect(await screen.findByText("plain text")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Raw" })).not.toBeInTheDocument();
	});

	it("names a file that is not text instead of showing it", async () => {
		withFolders({
			[SPECS]: [
				fileNode(SPECS, "shot.png"),
				fileNode(SPECS, "dump.dat"),
				fileNode(SPECS, "huge.md"),
			],
		});
		api.readFile.mockImplementation(async (path: string) =>
			path.endsWith("dump.dat")
				? { success: true, data: "\u0000\u0001" }
				: { success: false, error: "File too large (max 1MB)" },
		);
		renderDocs();

		// Read, but its bytes are not text.
		await waitFor(() => expect(api.readFile).toHaveBeenCalledWith(`${SPECS}/dump.dat`));
		expect(
			await screen.findByText(
				"This file is not text, so it has no preview. Open it in the IDE to see it.",
			),
		).toBeInTheDocument();

		// An image is never read.
		fireEvent.click(screen.getByRole("option", { name: /huge\.md/ }));
		expect(await screen.findByText(/too large to preview/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /shot\.png/ }));
		expect(
			await screen.findByText(
				"This file is not text, so it has no preview. Open it in the IDE to see it.",
			),
		).toBeInTheDocument();
		expect(api.readFile).not.toHaveBeenCalledWith(`${SPECS}/shot.png`);

		fireEvent.click(screen.getByRole("option", { name: /huge\.md/ }));
		expect(
			await screen.findByText(
				"This file is too large to preview (over 1 MB). Open it in the IDE to see it.",
			),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Raw" })).not.toBeInTheDocument();
	});

	it("skips a subfolder it cannot list, stops at three levels and at 400 files", async () => {
		const many = Array.from({ length: 405 }, (_, i) =>
			fileNode(`${SPECS}/a/b`, `f${String(i).padStart(3, "0")}.txt`),
		);
		withFolders({
			[SPECS]: [dirNode(SPECS, "a"), dirNode(SPECS, "locked"), fileNode(SPECS, "spec.md")],
			[`${SPECS}/a`]: [dirNode(`${SPECS}/a`, "b")],
			[`${SPECS}/a/b`]: [dirNode(`${SPECS}/a/b`, "c"), ...many],
			[`${SPECS}/a/b/c`]: [fileNode(`${SPECS}/a/b/c`, "too-deep.md")],
		});
		renderDocs();

		expect(await screen.findByRole("option", { name: /The specification/ })).toBeInTheDocument();
		expect(screen.getAllByRole("option")).toHaveLength(400);
		expect(api.listDirectory).not.toHaveBeenCalledWith(`${SPECS}/a/b/c`);
		expect(screen.queryByText("Failed to load files")).not.toBeInTheDocument();
	});

	it("still lists the task's own files above the documents, a JSON one formatted", async () => {
		withFolders({ [SPECS]: [fileNode(SPECS, "spec.md")] });
		api.getWorktreeStatus.mockResolvedValue({
			success: true,
			data: { exists: true, worktreePath: "/wt" },
		});
		api.getWorktreeDiff.mockResolvedValue({
			success: true,
			data: {
				files: [{ path: "appsettings.json", status: "modified", additions: 1, deletions: 0 }],
				summary: "",
			},
		});
		api.worktreeReadFile.mockResolvedValue({ success: true, data: '{"a":1}' });
		renderDocs();

		// The task's own file comes first and opens first, formatted.
		await waitFor(
			() => expect(document.querySelector("pre")?.textContent).toBe('{\n  "a": 1\n}'),
			{ timeout: 3000 },
		);
		fireEvent.click(screen.getByRole("option", { name: /The specification/ }));
		expect(
			await screen.findByRole("heading", { name: "Notes" }, { timeout: 3000 }),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /appsettings\.json/ }));
		await waitFor(
			() => expect(document.querySelector("pre")?.textContent).toBe('{\n  "a": 1\n}'),
			{ timeout: 3000 },
		);
		expect(screen.queryByRole("button", { name: "Raw" })).not.toBeInTheDocument();
	});

	it("says when the spec folder holds no document yet", async () => {
		withFolders({ [SPECS]: [] });
		renderDocs();
		expect(
			await screen.findByText("The task has no working documents yet"),
		).toBeInTheDocument();
	});

	it("shows an empty document as empty", async () => {
		withFolders({ [SPECS]: [fileNode(SPECS, "spec.md")] });
		api.readFile.mockResolvedValue({ success: true, data: "" });
		renderDocs();
		expect(await screen.findByText("Empty file")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Raw" })).not.toBeInTheDocument();
	});

	it("drops a document read that answers after another pick", async () => {
		withFolders({ [SPECS]: [fileNode(SPECS, "a.md"), fileNode(SPECS, "b.md")] });
		let answer: ((value: { success: boolean; error: string }) => void) | undefined;
		api.readFile.mockImplementation((path: string) =>
			path.endsWith("a.md")
				? new Promise((resolve) => {
						answer = resolve;
					})
				: Promise.resolve({ success: true, data: "# B" }),
		);
		renderDocs();

		await waitFor(() => expect(answer).toBeDefined());
		fireEvent.click(screen.getByRole("option", { name: /b\.md/ }));
		expect(await screen.findByRole("heading", { name: "B" })).toBeInTheDocument();
		answer?.({ success: false, error: "File too large (max 1MB)" });
		await waitFor(() =>
			expect(screen.getByRole("heading", { name: "B" })).toBeInTheDocument(),
		);
		expect(screen.queryByText(/too large/)).not.toBeInTheDocument();
	});
});
