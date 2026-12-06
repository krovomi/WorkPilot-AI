/**
 * @vitest-environment jsdom
 */
/**
 * L'onglet Documents de travail (ex-Fichiers), au-delà du cas nominal : lectures qui échouent,
 * JSON mis en forme, navigation au clavier, ouverture dans l'IDE, et les réponses qui arrivent
 * après un autre choix. Les fichiers que la tâche a changés sont dans l'onglet Changements
 * (task-changes/__tests__/).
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

const SPECS = "/repo/.workpilot/specs/001-test";

const api = {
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
		specsPath: SPECS,
		...overrides,
	} as Task;
}

function specFiles(...names: string[]) {
	api.listDirectory.mockResolvedValue({
		success: true,
		data: names.map((name) => ({ name, path: `${SPECS}/${name}`, isDirectory: false })),
	});
}

function renderFiles(task: Task) {
	return render(
		<TooltipProvider>
			<TaskFiles task={task} />
		</TooltipProvider>,
	);
}

function option(name: RegExp) {
	return screen.getByRole("option", { name });
}

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	specFiles("a.md", "b.md", "c.md");
	api.readFile.mockResolvedValue({ success: true, data: "text" });
	api.worktreeOpenInIDE.mockResolvedValue({ success: true });
});
afterEach(() => {
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = savedApi;
	useSettingsStore.setState(initialSettings, true);
});

describe("TaskFiles listing", () => {
	it("lists the spec folder by group, known documents first, subfolders included", async () => {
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
		renderFiles(makeTask());

		await screen.findByRole("option", { name: /memory\/notes\.md/ });
		const names = screen.getAllByRole("option").map((o) => o.getAttribute("title"));
		expect(names).toEqual(["spec.md", "a.md", "b.json", "memory/notes.md"]);
	});

	it("says so when the spec folder is empty", async () => {
		specFiles();
		renderFiles(makeTask());
		expect(
			await screen.findByText("The task has no working documents yet"),
		).toBeInTheDocument();
		expect(screen.getByText("Select a file to view its contents")).toBeInTheDocument();
	});

	it("offers a retry when the spec folder cannot be listed", async () => {
		api.listDirectory
			.mockResolvedValueOnce({ success: false, error: "EACCES" })
			.mockResolvedValueOnce({
				success: true,
				data: [{ name: "spec.md", path: `${SPECS}/spec.md`, isDirectory: false }],
			});
		renderFiles(makeTask());

		expect(await screen.findByText("Failed to load files")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByRole("option", { name: /spec\.md/ })).toBeInTheDocument();
		expect(screen.queryByText("Failed to load files")).not.toBeInTheDocument();
	});

	it("reloads the list on refresh", async () => {
		renderFiles(makeTask());
		await screen.findByRole("option", { name: /a\.md/ });
		specFiles("z.md");
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(await screen.findByRole("option", { name: /z\.md/ })).toBeInTheDocument();
	});
});

describe("TaskFiles content", () => {
	it("says why a document could not be read, and reads it again on retry", async () => {
		api.readFile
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
		specFiles("plan.json", "raw.json");
		api.readFile.mockImplementation(async (path: string) =>
			path.endsWith("plan.json")
				? { success: true, data: '{"phases":[1]}' }
				: { success: true, data: "{not json" },
		);
		renderFiles(makeTask());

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
		api.readFile
			.mockResolvedValueOnce({ success: false, error: "ENOENT" })
			.mockResolvedValueOnce({ success: true })
			.mockRejectedValueOnce("bridge closed");
		renderFiles(makeTask());

		expect(await screen.findByText("ENOENT")).toBeInTheDocument();
		fireEvent.click(option(/b\.md/));
		expect(await screen.findByText("The file could not be read.")).toBeInTheDocument();
		fireEvent.click(option(/c\.md/));
		expect(await screen.findByText("bridge closed")).toBeInTheDocument();
	});

	it("drops a read or a failure that answers after another pick", async () => {
		let answerA: (value: unknown) => void = () => undefined;
		let failB: (reason: unknown) => void = () => undefined;
		api.readFile
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						answerA = resolve;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise((_, reject) => {
						failB = reject;
					}),
			)
			.mockResolvedValueOnce({ success: true, data: "C wins" });
		renderFiles(makeTask());

		await waitFor(() => expect(api.readFile).toHaveBeenCalled());
		fireEvent.click(option(/b\.md/));
		fireEvent.click(option(/c\.md/));
		expect(await screen.findByText("C wins")).toBeInTheDocument();

		await act(async () => {
			answerA({ success: true, data: "A is late" });
			failB(new Error("too late"));
		});
		expect(screen.getByText("C wins")).toBeInTheDocument();
		expect(screen.queryByText("A is late")).not.toBeInTheDocument();
		expect(screen.queryByText("too late")).not.toBeInTheDocument();
	});

	it("opens the first document once under the double effects of strict mode", async () => {
		render(
			<StrictMode>
				<TooltipProvider>
					<TaskFiles task={makeTask()} />
				</TooltipProvider>
			</StrictMode>,
		);
		await waitFor(() => expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true"));
		expect(api.readFile.mock.calls.length).toBeLessThanOrEqual(2);
	});
});

describe("TaskFiles keyboard and IDE", () => {
	it("moves through the list with the arrows, Home and End", async () => {
		renderFiles(makeTask());
		const list = await screen.findByRole("listbox");
		await waitFor(() => expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true"));

		fireEvent.keyDown(list, { key: "ArrowUp" });
		expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(option(/b\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "End" });
		expect(option(/c\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(option(/c\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "ArrowUp" });
		expect(option(/b\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "Home" });
		expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "a" });
		expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true");
	});

	it("ignores the keys in an empty list", async () => {
		specFiles();
		renderFiles(makeTask());
		const list = await screen.findByRole("listbox");
		await waitFor(() => expect(list).toHaveAttribute("tabindex", "-1"));
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(screen.queryByRole("option")).not.toBeInTheDocument();
	});

	it("opens the spec folder in the IDE", async () => {
		useSettingsStore.setState({
			settings: { ...initialSettings.settings, preferredIDE: "vscode" },
		});
		renderFiles(makeTask());
		await waitFor(() => expect(option(/a\.md/)).toHaveAttribute("aria-selected", "true"));

		fireEvent.click(screen.getByRole("button", { name: "Open in IDE" }));
		await waitFor(() =>
			expect(api.worktreeOpenInIDE).toHaveBeenCalledWith(SPECS, "vscode"),
		);

		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		api.worktreeOpenInIDE.mockRejectedValueOnce(new Error("no IDE"));
		fireEvent.click(screen.getByRole("button", { name: "Open in IDE" }));
		await waitFor(() =>
			expect(error).toHaveBeenCalledWith("Failed to open in IDE:", expect.any(Error)),
		);
		error.mockRestore();
	});
});
