/**
 * @vitest-environment jsdom
 */
/**
 * Les tests générés pour les fichiers d'une tâche : une stratégie par fichier,
 * une seule question sur le dossier pour tout le lot, chaque fichier écrit dans
 * le worktree, et chaque échec nommé sur sa ligne.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task, WorktreeDiff } from "../../../../shared/types";
import { TaskTestGenerator } from "../TaskTestGenerator";

const { prompt, toast, useTestLibraries, addMissingPackages } = vi.hoisted(() => {
	const addMissingPackages = vi.fn();
	return {
		prompt: vi.fn(),
		toast: vi.fn(),
		addMissingPackages,
		useTestLibraries: vi.fn(() => ({
			selection: null,
			chosen: ["vitest"],
			missing: [],
			loading: false,
			installing: false,
			report: null,
			error: null,
			toggle: vi.fn(),
			resetToProject: vi.fn(),
			addMissingPackages,
		})),
	};
});

vi.mock("../../../hooks/use-test-destination-prompt", () => ({
	useTestDestinationPrompt: () => ({
		prompt,
		pending: null,
		confirm: vi.fn(),
		cancel: vi.fn(),
	}),
}));
vi.mock("../../../hooks/use-test-libraries", () => ({ useTestLibraries }));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../../test-generation/TestDestinationDialog", () => ({
	TestDestinationDialog: () => null,
}));
vi.mock("../../test-generation/TestLibrariesPicker", () => ({
	TestLibrariesPicker: ({
		onAddPackages,
		canInstall,
	}: {
		onAddPackages: () => void;
		canInstall: boolean;
	}) => (
		<button type="button" onClick={onAddPackages}>
			{`add packages ${canInstall}`}
		</button>
	),
}));

const WT = "/work/wt";

const task = {
	id: "t1",
	title: "Login form",
	description: "Users sign in with an email.",
} as Task;

function diff(paths: string[], deleted: string[] = []): WorktreeDiff {
	return {
		files: [
			...paths.map((path) => ({ path, status: "modified" })),
			...deleted.map((path) => ({ path, status: "deleted" })),
		],
	} as unknown as WorktreeDiff;
}

type Outcome =
	| { result: { test_file_path?: string; test_file_content?: string } }
	| { error: unknown }
	| "never";

const api = globalThis.electronAPI as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
let outcomes: Outcome[];
let onComplete: ((data: unknown) => void) | null;
let onError: ((error: unknown) => void) | null;
const generateUnitTests = vi.fn();
const generateE2ETests = vi.fn();
const worktreeWriteFile = vi.fn();
const removeComplete = vi.fn();
const removeError = vi.fn();

function answerNext() {
	const outcome = outcomes.shift() ?? "never";
	if (outcome === "never") return;
	queueMicrotask(() => {
		if ("result" in outcome) onComplete?.({ result: outcome.result });
		else onError?.(outcome.error);
	});
}

const BRIDGE = {
	onTestGenerationComplete: (cb: (data: unknown) => void) => {
		onComplete = cb;
	},
	onTestGenerationError: (cb: (error: unknown) => void) => {
		onError = cb;
	},
	removeTestGenerationCompleteListener: removeComplete,
	removeTestGenerationErrorListener: removeError,
	generateUnitTests,
	generateE2ETests,
	worktreeWriteFile,
};

beforeEach(() => {
	vi.clearAllMocks();
	outcomes = [];
	onComplete = null;
	onError = null;
	for (const key of Object.keys(BRIDGE)) saved[key] = api[key];
	Object.assign(api, BRIDGE);
	generateUnitTests.mockImplementation(answerNext);
	generateE2ETests.mockImplementation(answerNext);
	worktreeWriteFile.mockResolvedValue({ success: true });
	prompt.mockResolvedValue({ cancelled: false, directory: undefined, destination: null });
});
afterEach(() => {
	Object.assign(api, saved);
});

function generateButton() {
	return screen.getByRole("button", { name: /^Generate/ });
}

describe("TaskTestGenerator", () => {
	it("shows nothing without a worktree or a testable change", () => {
		const { container, rerender } = render(
			<TaskTestGenerator task={task} worktreeDiff={diff(["src/utils/math.ts"])} />,
		);
		expect(container).toBeEmptyDOMElement();

		rerender(
			<TaskTestGenerator
				task={task}
				worktreeDiff={diff(["README.md"], ["src/old.ts"])}
				worktreePath={WT}
			/>,
		);
		expect(container).toBeEmptyDOMElement();

		rerender(<TaskTestGenerator task={task} worktreeDiff={null} worktreePath={WT} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("lists each testable file with its strategy, all picked", () => {
		render(
			<TaskTestGenerator
				task={task}
				worktreeDiff={diff([
					"src/utils/math.ts",
					"src/api/users.controller.ts",
					"src/pages/Login.tsx",
					"src/MainWindow.xaml.cs",
					"README.md",
				])}
				worktreePath={`${WT}\\`}
			/>,
		);

		expect(screen.getByText("Unit")).toBeInTheDocument();
		expect(screen.getByText("API")).toBeInTheDocument();
		expect(screen.getByText("Web E2E")).toBeInTheDocument();
		expect(screen.getByText("Desktop UI")).toBeInTheDocument();
		expect(screen.queryByText("README.md")).not.toBeInTheDocument();
		expect(generateButton()).toHaveTextContent("Generate (4)");
		// The project's libraries are read from the first testable file.
		expect(useTestLibraries).toHaveBeenLastCalledWith(
			`${WT}//src/utils/math.ts`,
			`${WT}\\`,
		);

		fireEvent.click(screen.getByRole("button", { name: "add packages true" }));
		expect(addMissingPackages).toHaveBeenCalled();
	});

	it("asks once for the folder, writes each test into the worktree and says so", async () => {
		const onTestsWritten = vi.fn();
		prompt
			.mockResolvedValueOnce({ cancelled: false, directory: "tests", destination: null })
			.mockResolvedValueOnce({ cancelled: false, directory: undefined, destination: null });
		outcomes = [
			{ result: { test_file_path: `${WT}/tests/math.test.ts`, test_file_content: "unit" } },
			{ result: { test_file_path: "tests\\login.spec.ts", test_file_content: "e2e" } },
		];
		render(
			<TaskTestGenerator
				task={task}
				worktreeDiff={diff(["src/utils/math.ts", "src/pages/Login.tsx", "routes/api.py"])}
				worktreePath={WT}
				onTestsWritten={onTestsWritten}
			/>,
		);
		// Leave the API route out of this run.
		fireEvent.click(screen.getAllByRole("checkbox")[2]);
		expect(generateButton()).toHaveTextContent("Generate (2)");

		await act(async () => {
			fireEvent.click(generateButton());
		});
		await waitFor(() => expect(onTestsWritten).toHaveBeenCalled());

		expect(prompt).toHaveBeenNthCalledWith(1, `${WT}/src/utils/math.ts`, WT, {
			remembered: undefined,
		});
		expect(prompt).toHaveBeenNthCalledWith(2, `${WT}/src/pages/Login.tsx`, WT, {
			remembered: "tests",
		});
		expect(generateUnitTests).toHaveBeenCalledWith(
			`${WT}/src/utils/math.ts`,
			undefined,
			undefined,
			WT,
			"tests",
			["vitest"],
		);
		expect(generateE2ETests).toHaveBeenCalledWith(
			"Login form\n\nUsers sign in with an email.",
			`${WT}/src/pages/Login.tsx`,
			WT,
			undefined,
			["vitest"],
		);
		expect(worktreeWriteFile).toHaveBeenNthCalledWith(1, WT, "tests/math.test.ts", "unit");
		expect(worktreeWriteFile).toHaveBeenNthCalledWith(2, WT, "tests/login.spec.ts", "e2e");
		expect(removeComplete).toHaveBeenCalledTimes(2);
		expect(removeError).toHaveBeenCalledTimes(2);
		expect(screen.getAllByText("Written")).toHaveLength(2);
		expect(screen.getByTitle("tests/math.test.ts")).toBeInTheDocument();
		expect(toast).toHaveBeenCalledWith({
			title: "Tests generated",
			description: "2 test files written into the worktree.",
		});
		expect(generateButton()).toBeEnabled();
	});

	it("names each failure on its line and toasts nothing when no test was written", async () => {
		outcomes = [
			{ result: { test_file_path: "tests/a.test.ts" } },
			{ error: { message: "Provider refused", code: "provider" } },
			{ result: { test_file_path: "/elsewhere/c.test.ts", test_file_content: "c" } },
			{ result: { test_file_path: "tests/d.test.ts", test_file_content: "d" } },
			{ result: { test_file_path: "tests/e.test.ts", test_file_content: "e" } },
			{ result: { test_file_path: "tests/f.test.ts", test_file_content: "f" } },
		];
		worktreeWriteFile
			.mockResolvedValueOnce({ success: false, error: "disk full" })
			.mockResolvedValueOnce({ success: false })
			.mockRejectedValueOnce("write refused");
		const onTestsWritten = vi.fn();
		render(
			<TaskTestGenerator
				task={{ ...task, description: undefined } as unknown as Task}
				worktreeDiff={diff(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "src/pages/F.tsx"])}
				worktreePath={WT}
				onTestsWritten={onTestsWritten}
			/>,
		);

		await act(async () => {
			fireEvent.click(generateButton());
		});
		await waitFor(() => expect(screen.getAllByText("Failed")).toHaveLength(6));

		const reasons = screen.getAllByText("Failed").map((el) => el.closest("span")?.title);
		expect(reasons).toEqual([
			"The generator produced no tests.",
			"Provider refused",
			"The tests were written to /elsewhere/c.test.ts, outside this task's worktree, so they are not part of its diff.",
			"disk full",
			"Could not write the test file into the worktree.",
			"write refused",
		]);
		// No description: the title alone is the user story.
		expect(generateE2ETests).toHaveBeenCalledWith(
			"Login form",
			`${WT}/src/pages/F.tsx`,
			WT,
			undefined,
			["vitest"],
		);
		expect(toast).not.toHaveBeenCalled();
		expect(onTestsWritten).not.toHaveBeenCalled();
	});

	it("stops the batch when the folder question is cancelled", async () => {
		prompt.mockResolvedValueOnce({ cancelled: true, destination: null });
		render(
			<TaskTestGenerator
				task={task}
				worktreeDiff={diff(["a.ts", "b.ts"])}
				worktreePath={WT}
			/>,
		);
		await act(async () => {
			fireEvent.click(generateButton());
		});
		expect(prompt).toHaveBeenCalledTimes(1);
		expect(generateUnitTests).not.toHaveBeenCalled();
		expect(generateButton()).toBeEnabled();
	});

	it("disables the run when nothing is picked", () => {
		render(
			<TaskTestGenerator task={task} worktreeDiff={diff(["a.ts"])} worktreePath={WT} />,
		);
		fireEvent.click(screen.getByRole("checkbox"));
		expect(generateButton()).toBeDisabled();
		expect(generateButton()).toHaveTextContent("Generate (0)");
	});

	it("drops a result that arrives after the panel closed", async () => {
		outcomes = ["never"];
		const { unmount } = render(
			<TaskTestGenerator task={task} worktreeDiff={diff(["a.ts", "b.ts"])} worktreePath={WT} />,
		);
		await act(async () => {
			fireEvent.click(generateButton());
		});
		await waitFor(() => expect(generateUnitTests).toHaveBeenCalledTimes(1));
		unmount();

		await act(async () => {
			onComplete?.({ result: { test_file_path: "tests/a.test.ts", test_file_content: "a" } });
		});
		// The file the generator made is still written, then the batch stops:
		// the second file is never asked for and nobody is left to tell.
		expect(worktreeWriteFile).toHaveBeenCalledWith(WT, "tests/a.test.ts", "a");
		expect(prompt).toHaveBeenCalledTimes(1);
		expect(toast).not.toHaveBeenCalled();
	});
});
