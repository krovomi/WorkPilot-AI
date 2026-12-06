/**
 * @vitest-environment jsdom
 */
/**
 * L'onglet Documents de travail (ex-Fichiers), au-delà du cas nominal : lectures qui échouent, diff
 * affiché à la place du texte, JSON mis en forme, navigation au clavier,
 * ouverture dans l'IDE, et les réponses qui arrivent après un autre choix.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task } from "../../../../shared/types";
import { useSettingsStore } from "../../../stores/settings-store";
import { TooltipProvider } from "../../ui/tooltip";
import { TaskFiles } from "../TaskFiles";

const WORKTREE = "/repo/.workpilot/worktrees/tasks/001-test";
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
const initialSettings = useSettingsStore.getState();

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "001-test",
		specId: "001-test",
		projectId: "proj-1",
		title: "Test",
		status: "done",
		subtasks: [],
		...overrides,
	} as Task;
}

function diffFile(path: string, extra: object = {}) {
	return { path, status: "modified", additions: 1, deletions: 0, ...extra };
}

function withDiff(files: object[]) {
	api.getWorktreeDiff.mockResolvedValue({ success: true, data: { files, summary: "" } });
}

function renderFiles(task: Task, projectPath: string | null = "/repo") {
	return render(
		<TooltipProvider>
			<TaskFiles task={task} projectPath={projectPath ?? undefined} />
		</TooltipProvider>,
	);
}

function option(name: RegExp) {
	return screen.getByRole("option", { name });
}

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	api.getWorktreeStatus.mockResolvedValue({
		success: true,
		data: { exists: true, worktreePath: WORKTREE },
	});
	withDiff([diffFile("src/app/main.ts")]);
	api.worktreeReadFile.mockResolvedValue({ success: true, data: "main\n" });
	api.listDirectory.mockResolvedValue({ success: true, data: [] });
	api.readFile.mockResolvedValue({ success: true, data: "# Spec" });
	api.worktreeOpenInIDE.mockResolvedValue({ success: true });
});
afterEach(() => {
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = savedApi;
	useSettingsStore.setState(initialSettings, true);
});

describe("TaskFiles listing", () => {
	it("shows its folder under a nested file, and the spec folder by group, known documents first", async () => {
		api.listDirectory.mockImplementation(async (dir: string) => ({
			success: true,
			data:
				dir === SPECS
					? [
							{ name: "memory", path: `${SPECS}/memory`, isDirectory: true },
							{ name: "b.json", path: `${SPECS}/b.json`, isDirectory: false },
							{ name: "a.md", path: `${SPECS}/a.md`, isDirectory: false },
							{ name: "spec.md", path: `${SPECS}/spec.md`, isDirectory: false },
						]
					: [{ name: "notes.md", path: `${dir}/notes.md`, isDirectory: false }],
		}));
		renderFiles(makeTask({ specsPath: SPECS }));

		await screen.findByRole("option", { name: /memory\/notes\.md/ });
		const names = screen.getAllByRole("option").map((o) => o.getAttribute("title"));
		expect(names).toEqual([
			"src/app/main.ts",
			"spec.md",
			"a.md",
			"b.json",
			"memory/notes.md",
		]);
		expect(screen.getByText("src/app")).toBeInTheDocument();
	});

	it("says there is nothing at all for a task without changes or spec folder", async () => {
		withDiff([]);
		renderFiles(makeTask({ subtasks: undefined }));
		expect(await screen.findByText("No files found")).toBeInTheDocument();
		expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
	});

	it("keeps the list when the task has a spec folder, even an empty one", async () => {
		withDiff([]);
		renderFiles(makeTask({ specsPath: SPECS }));
		expect(
			await screen.findByText("The task created or changed no files"),
		).toBeInTheDocument();
		expect(
			screen.getByText("The task has no working documents yet"),
		).toBeInTheDocument();
		expect(screen.getByText("Select a file to view its contents")).toBeInTheDocument();
	});

	it("reports why the changes could not be read", async () => {
		api.getWorktreeDiff.mockRejectedValueOnce(new Error("git crashed"));
		renderFiles(makeTask());
		expect(await screen.findByText("git crashed")).toBeInTheDocument();

		// Without a status the diff alone still lists the changes.
		api.getWorktreeStatus.mockRejectedValueOnce(new Error("main gone"));
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(await screen.findByRole("option", { name: /main\.ts/ })).toBeInTheDocument();

		api.getWorktreeDiff.mockRejectedValueOnce("timeout");
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(await screen.findByText("timeout")).toBeInTheDocument();
	});

	it("reads the changes from the project when the worktree has no path", async () => {
		api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: true } });
		withDiff([]);
		renderFiles(
			makeTask({
				subtasks: [
					{ id: "1", files: ["notes.txt"] },
					{ id: "2" },
				] as unknown as Task["subtasks"],
			}),
		);
		await waitFor(() =>
			expect(api.worktreeReadFile).toHaveBeenCalledWith("/repo", "notes.txt"),
		);
		expect(screen.getByText("From the files the subtasks recorded")).toBeInTheDocument();
	});

	it("offers a retry when the spec folder cannot be listed", async () => {
		api.listDirectory
			.mockResolvedValueOnce({ success: false, error: "EACCES" })
			.mockResolvedValueOnce({
				success: true,
				data: [{ name: "spec.md", path: `${SPECS}/spec.md`, isDirectory: false }],
			});
		renderFiles(makeTask({ specsPath: SPECS }));

		expect(await screen.findByText("Failed to load files")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByRole("option", { name: /spec\.md/ })).toBeInTheDocument();
		expect(screen.queryByText("Failed to load files")).not.toBeInTheDocument();
	});
});

describe("TaskFiles content", () => {
	it("shows a file's diff when it cannot be read, coloured by line", async () => {
		api.worktreeReadFile.mockResolvedValue({ success: false, error: "binary file" });
		withDiff([
			diffFile("logo.png", {
				patch: "--- a/logo.png\n+++ b/logo.png\n-old\n+new\n\n context",
			}),
		]);
		const { container } = renderFiles(makeTask());

		expect(await screen.findByText("+new")).toHaveClass("text-success");
		expect(screen.getByText("-old")).toHaveClass("text-destructive");
		expect(screen.getByText("+++ b/logo.png")).toHaveClass("text-muted-foreground");
		expect(screen.getByText("--- a/logo.png")).toHaveClass("text-muted-foreground");
		// An empty line keeps its height.
		const lines = container.querySelectorAll("pre > span");
		expect(lines[4].textContent).toBe(" ");
	});

	it("says why a file could not be read, and reads it again on retry", async () => {
		api.worktreeReadFile
			.mockResolvedValueOnce({ success: false, error: "EISDIR" })
			.mockResolvedValueOnce({ success: false })
			.mockResolvedValueOnce({ success: true, data: "" });
		renderFiles(makeTask());

		expect(await screen.findByText("EISDIR")).toBeInTheDocument();
		expect(screen.getByText("Failed to load file content")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("The file could not be read.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("Empty file")).toBeInTheDocument();
	});

	it("formats a JSON spec file, and shows a broken one as it is", async () => {
		api.listDirectory.mockResolvedValue({
			success: true,
			data: [
				{ name: "plan.json", path: `${SPECS}/plan.json`, isDirectory: false },
				{ name: "raw.json", path: `${SPECS}/raw.json`, isDirectory: false },
			],
		});
		api.readFile.mockImplementation(async (path: string) =>
			path.endsWith("plan.json")
				? { success: true, data: '{"phases":[1]}' }
				: { success: true, data: "{not json" },
		);
		withDiff([]);
		renderFiles(makeTask({ specsPath: SPECS }));

		// Readable first, the raw JSON one click away.
		fireEvent.click(await screen.findByRole("button", { name: "Raw" }));
		await waitFor(() =>
			expect(document.querySelector("pre")?.textContent).toBe(
				'{\n  "phases": [\n    1\n  ]\n}',
			),
		);
		fireEvent.click(option(/raw\.json/));
		expect(await screen.findByText("{not json")).toBeInTheDocument();
	});

	it("names a spec file that could not be read", async () => {
		api.listDirectory.mockResolvedValue({
			success: true,
			data: [
				{ name: "a.md", path: `${SPECS}/a.md`, isDirectory: false },
				{ name: "b.md", path: `${SPECS}/b.md`, isDirectory: false },
				{ name: "c.md", path: `${SPECS}/c.md`, isDirectory: false },
			],
		});
		api.readFile
			.mockResolvedValueOnce({ success: false, error: "ENOENT" })
			.mockResolvedValueOnce({ success: true })
			.mockRejectedValueOnce("bridge closed");
		withDiff([]);
		renderFiles(makeTask({ specsPath: SPECS }));

		expect(await screen.findByText("ENOENT")).toBeInTheDocument();
		fireEvent.click(option(/b\.md/));
		expect(await screen.findByText("The file could not be read.")).toBeInTheDocument();
		fireEvent.click(option(/c\.md/));
		expect(await screen.findByText("bridge closed")).toBeInTheDocument();
	});

	it("drops a spec read or a failure that answers after another pick", async () => {
		api.listDirectory.mockResolvedValue({
			success: true,
			data: [
				{ name: "a.md", path: `${SPECS}/a.md`, isDirectory: false },
				{ name: "b.md", path: `${SPECS}/b.md`, isDirectory: false },
			],
		});
		withDiff([diffFile("main.ts")]);
		let answerSpec: (value: unknown) => void = () => undefined;
		let failTask: (reason: unknown) => void = () => undefined;
		api.worktreeReadFile.mockImplementationOnce(
			() =>
				new Promise((_, reject) => {
					failTask = reject;
				}),
		);
		api.readFile
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						answerSpec = resolve;
					}),
			)
			.mockResolvedValueOnce({ success: true, data: "B wins" });
		renderFiles(makeTask({ specsPath: SPECS }));

		await waitFor(() => expect(api.worktreeReadFile).toHaveBeenCalled());
		fireEvent.click(option(/a\.md/));
		fireEvent.click(option(/b\.md/));
		expect(await screen.findByText("B wins")).toBeInTheDocument();

		await act(async () => {
			answerSpec({ success: true, data: "A is late" });
			failTask(new Error("too late"));
		});
		expect(screen.getByText("B wins")).toBeInTheDocument();
		expect(screen.queryByText("A is late")).not.toBeInTheDocument();
		expect(screen.queryByText("too late")).not.toBeInTheDocument();
	});

	it("opens the first file once under the double effects of strict mode", async () => {
		render(
			<StrictMode>
				<TooltipProvider>
					<TaskFiles task={makeTask()} projectPath="/repo" />
				</TooltipProvider>
			</StrictMode>,
		);
		expect(await screen.findByText("main")).toBeInTheDocument();
		expect(api.worktreeReadFile.mock.calls.length).toBeLessThanOrEqual(2);
		expect(option(/main\.ts/)).toHaveAttribute("aria-selected", "true");
	});
});

describe("TaskFiles keyboard and IDE", () => {
	it("moves through the list with the arrows, Home and End", async () => {
		withDiff([diffFile("a.ts"), diffFile("b.ts"), diffFile("c.ts", { status: "deleted", patch: "-c" })]);
		renderFiles(makeTask());
		const list = await screen.findByRole("listbox");
		await waitFor(() => expect(option(/a\.ts/)).toHaveAttribute("aria-selected", "true"));

		fireEvent.keyDown(list, { key: "ArrowUp" });
		expect(option(/a\.ts/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(option(/b\.ts/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "End" });
		expect(option(/c\.ts/)).toHaveAttribute("aria-selected", "true");
		expect(option(/c\.ts/).querySelector(".line-through")).toHaveTextContent("c.ts");
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(option(/c\.ts/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "ArrowUp" });
		expect(option(/b\.ts/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "Home" });
		expect(option(/a\.ts/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "a" });
		expect(option(/a\.ts/)).toHaveAttribute("aria-selected", "true");
	});

	it("ignores the keys in an empty list", async () => {
		withDiff([]);
		renderFiles(makeTask({ specsPath: SPECS }));
		const list = await screen.findByRole("listbox");
		await waitFor(() => expect(list).toHaveAttribute("tabindex", "-1"));
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(screen.queryByRole("option")).not.toBeInTheDocument();
	});

	it("opens the selected file's folder in the IDE", async () => {
		useSettingsStore.setState({
			settings: { ...initialSettings.settings, preferredIDE: "vscode" },
		});
		api.listDirectory.mockResolvedValue({
			success: true,
			data: [{ name: "spec.md", path: `${SPECS}/spec.md`, isDirectory: false }],
		});
		renderFiles(makeTask({ specsPath: SPECS }));
		await waitFor(() => expect(option(/main\.ts/)).toHaveAttribute("aria-selected", "true"));
		expect(screen.getByText("Modified")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Open in IDE" }));
		await waitFor(() =>
			expect(api.worktreeOpenInIDE).toHaveBeenCalledWith(WORKTREE, "vscode"),
		);

		fireEvent.click(option(/spec\.md/));
		fireEvent.click(await screen.findByRole("button", { name: "Open in IDE" }));
		await waitFor(() =>
			expect(api.worktreeOpenInIDE).toHaveBeenLastCalledWith(SPECS, "vscode"),
		);

		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		api.worktreeOpenInIDE.mockRejectedValueOnce(new Error("no IDE"));
		fireEvent.click(screen.getByRole("button", { name: "Open in IDE" }));
		await waitFor(() =>
			expect(error).toHaveBeenCalledWith("Failed to open in IDE:", expect.any(Error)),
		);
		error.mockRestore();
	});

	it("has no folder to open for a recorded file with nowhere to read it", async () => {
		useSettingsStore.setState({
			settings: { ...initialSettings.settings, preferredIDE: "vscode" },
		});
		api.getWorktreeStatus.mockResolvedValue({ success: false });
		withDiff([]);
		renderFiles(
			makeTask({ subtasks: [{ id: "1", files: ["x.ts"] }] as unknown as Task["subtasks"] }),
			null,
		);
		fireEvent.click(await screen.findByRole("button", { name: "Open in IDE" }));
		await act(async () => undefined);
		expect(api.worktreeOpenInIDE).not.toHaveBeenCalled();
		expect(api.worktreeReadFile).not.toHaveBeenCalled();
	});
});
