/** @vitest-environment jsdom */
/**
 * TaskMetadata, the cases the two neighbouring suites leave: the description
 * editor's keys on an empty or new description, a tracker's italics, the fold
 * following the content's size, an Azure DevOps hydration that has nothing to
 * do or ends late, the rationale and problem, Gherkin scenarios in the
 * criteria, switching the criteria editor between bullets and text, and the
 * "saved" notes of the criteria and of the extra note.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installRendererApi, type RendererApi } from "../../../../__tests__/helpers/renderer-api";
import i18n from "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import { TooltipProvider } from "../../ui/tooltip";
import { TaskMetadata } from "../TaskMetadata";

const { persist, updateTask, toast } = vi.hoisted(() => ({
	persist: vi.fn<(id: string, updates: unknown) => Promise<boolean>>(),
	updateTask: vi.fn(),
	toast: vi.fn(),
}));
vi.mock("../../../stores/task-store", () => ({
	persistUpdateTask: (id: string, updates: unknown) => persist(id, updates),
	useTaskStore: { getState: () => ({ updateTask }) },
}));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../TaskBlockers", () => ({ TaskBlockers: () => null }));
vi.mock("../TaskStack", () => ({ TaskStack: () => null }));
// Its own tests: tracker-links/TrackerLinks.test.tsx (it reads the task store as a hook).
vi.mock("../../tracker-links/TrackerLinksSection", () => ({ TrackerLinksSection: () => null }));

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		projectId: "p1",
		title: "Export",
		description: "Add a CSV export.",
		createdAt: new Date("2026-11-01T10:00:00Z"),
		updatedAt: new Date("2026-11-02T10:00:00Z"),
		metadata: { sourceType: "manual" },
		...overrides,
	} as unknown as Task;
}

const wrapper = ({ children }: { children: React.ReactNode }) => <TooltipProvider>{children}</TooltipProvider>;

function setup(task: Task) {
	return render(<TaskMetadata task={task} editable />, { wrapper });
}

let api: RendererApi;

function useApi(overrides: Record<string, unknown> = {}) {
	api?.restore();
	api = installRendererApi({ openExternal: vi.fn(), ...overrides });
}

beforeEach(async () => {
	await i18n.changeLanguage("en");
	persist.mockReset().mockResolvedValue(true);
	useApi({ hydrateAzureDevOpsTaskDisplay: vi.fn(async () => ({ success: false })) });
});
afterEach(() => {
	cleanup();
	api.restore();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});

const descriptionField = () => screen.getByRole("textbox", { name: "Description" });

describe("TaskMetadata: the description editor", () => {
	it("writes a first description, saving only with Ctrl or Cmd and some text", async () => {
		setup(makeTask({ description: undefined }));
		fireEvent.click(screen.getByRole("button", { name: "Add a description" }));
		expect(descriptionField()).toHaveValue("");
		expect(descriptionField()).toHaveFocus();

		fireEvent.keyDown(descriptionField(), { key: "Enter", ctrlKey: true });
		expect(persist).not.toHaveBeenCalled();

		fireEvent.change(descriptionField(), { target: { value: "Export the orders" } });
		expect(fireEvent.keyDown(descriptionField(), { key: "Enter" })).toBe(true);
		expect(persist).not.toHaveBeenCalled();

		fireEvent.keyDown(descriptionField(), { key: "Enter", metaKey: true });
		await waitFor(() => expect(persist).toHaveBeenCalledWith("t1", { description: "Export the orders" }));
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull());
	});

	it("draws a tracker's italics in the theme's colours", () => {
		setup(makeTask({ description: "<p><em>Soon</em> and <i>now</i></p>" }));
		expect(screen.getByText("Soon")).toHaveClass("italic");
		expect(screen.getByText("now")).toHaveClass("italic");
	});
});

describe("TaskMetadata: folding with the content's size", () => {
	type Observer = { callback: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> };
	let observers: Observer[];

	beforeEach(() => {
		observers = [];
		vi.stubGlobal(
			"ResizeObserver",
			class {
				observe = vi.fn();
				disconnect = vi.fn();
				unobserve = vi.fn();
				constructor(callback: () => void) {
					observers.push({ callback, observe: this.observe, disconnect: this.disconnect });
				}
			},
		);
	});

	it("checks again, once, after the content stops changing size", async () => {
		vi.useFakeTimers();
		try {
			const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(100);
			const view = setup(makeTask());
			const observer = observers.at(-1) as Observer;
			expect(observer.observe).toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

			height.mockReturnValue(900);
			act(() => {
				observer.callback();
				observer.callback();
			});
			await act(async () => vi.advanceTimersByTime(60));
			expect(screen.getByRole("button", { name: "Show more" })).toBeInTheDocument();

			act(() => observer.callback());
			view.unmount();
			expect(observer.disconnect).toHaveBeenCalled();
			height.mockRestore();
		} finally {
			vi.useRealTimers();
		}
	});

	it("lets the observer go when the card closes before any resize", () => {
		const view = setup(makeTask());
		const observer = observers.at(-1) as Observer;
		view.unmount();
		expect(observer.disconnect).toHaveBeenCalled();
	});
});

describe("TaskMetadata: Azure DevOps hydration", () => {
	const imported = (overrides: Partial<Task> = {}) =>
		makeTask({ title: "003-fen-tre", metadata: { sourceType: "imported" }, ...overrides } as Partial<Task>);

	it("has nothing to hydrate for an imported task without a title or images", () => {
		const hydrate = vi.fn();
		useApi({ hydrateAzureDevOpsTaskDisplay: hydrate });
		setup(imported({ title: "" }));
		expect(hydrate).not.toHaveBeenCalled();
	});

	it("keeps the title when the app cannot hydrate", async () => {
		useApi({});
		setup(imported());
		await act(async () => undefined);
		expect(updateTask).not.toHaveBeenCalled();
	});

	it("drops a hydration that ends after the card closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		useApi({ hydrateAzureDevOpsTaskDisplay: vi.fn(() => new Promise((resolve) => (answer = resolve))) });
		const view = setup(imported());
		view.unmount();
		await act(async () => answer({ success: true, data: { title: "Fenêtre" } }));
		expect(updateTask).not.toHaveBeenCalled();
	});
});

describe("TaskMetadata: details", () => {
	it("shows why the task exists and what it solves", () => {
		setup(
			makeTask({
				metadata: { rationale: "Finance asks weekly", problemSolved: "Manual copy-paste" },
			} as unknown as Partial<Task>),
		);
		expect(screen.getByText("Rationale")).toBeInTheDocument();
		expect(screen.getByText("Finance asks weekly")).toBeInTheDocument();
		expect(screen.getByText("Problem solved")).toBeInTheDocument();
		expect(screen.getByText("Manual copy-paste")).toBeInTheDocument();
	});
});

describe("TaskMetadata: acceptance criteria", () => {
	const withCriteria = (criteria: string[], extra: Record<string, unknown> = {}) =>
		makeTask({ metadata: { acceptanceCriteria: criteria, ...extra } } as unknown as Partial<Task>);
	const editCriteria = () => fireEvent.click(screen.getAllByRole("button", { name: "Edit" }).at(-1) as HTMLElement);

	it("groups Gherkin scenarios under their title, lines before them first", () => {
		setup(withCriteria(["Context first", "Scenario: Login", "Given a user", "  ", "Scénario : Empty"]));
		const scenario = screen.getByText("Scenario: Login");
		expect(scenario).toHaveClass("font-semibold");
		expect(screen.getByText("Given a user").closest("ul")).toHaveClass("border-l-2");
		expect(screen.getByText("Context first").closest("ul")).not.toHaveClass("border-l-2");
		const empty = screen.getByText("Scénario : Empty");
		expect(empty.parentElement?.querySelector("ul")).toBeNull();
	});

	it("switches between bullets and text, carrying the edits both ways", () => {
		setup(withCriteria(["One"]));
		editCriteria();
		fireEvent.click(screen.getByRole("button", { name: "Bullets" }));
		expect(screen.getByRole("textbox", { name: "Criterion 1" })).toHaveValue("One");

		fireEvent.click(screen.getByRole("button", { name: "Text" }));
		const text = screen.getByPlaceholderText("One criterion per line…");
		expect(text).toHaveValue("One");
		expect(screen.getByText("One criterion per line. Saved in task_metadata.json.")).toBeInTheDocument();
		fireEvent.change(text, { target: { value: "One\nTwo" } });

		fireEvent.click(screen.getByRole("button", { name: "Bullets" }));
		expect(screen.getByRole("textbox", { name: "Criterion 2" })).toHaveValue("Two");
	});

	it("puts the criteria back as they were on Cancel", () => {
		setup(withCriteria(["One"]));
		editCriteria();
		fireEvent.change(screen.getByRole("textbox", { name: "Criterion 1" }), { target: { value: "Changed" } });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByText("One")).toBeInTheDocument();
		editCriteria();
		expect(screen.getByRole("textbox", { name: "Criterion 1" })).toHaveValue("One");
	});

	it("says the criteria are saved when the editor opens again on them", async () => {
		const { rerender } = setup(withCriteria(["One"]));
		editCriteria();
		fireEvent.change(screen.getByRole("textbox", { name: "Criterion 1" }), { target: { value: "One more" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(persist).toHaveBeenCalledWith("t1", {
				metadata: { acceptanceCriteria: ["One more"], ignoreDescriptionCriteria: undefined },
			}),
		);
		rerender(<TaskMetadata task={withCriteria(["One more"])} editable />);
		editCriteria();
		expect(screen.getByText("Saved.")).toBeInTheDocument();
	});

	it("keeps the section closed after saving an empty list", async () => {
		setup(withCriteria(["One"]));
		editCriteria();
		fireEvent.click(screen.getByRole("button", { name: /Remove criterion 1/ }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(persist).toHaveBeenCalledWith("t1", {
				metadata: { acceptanceCriteria: [], ignoreDescriptionCriteria: undefined },
			}),
		);
		await waitFor(() => expect(screen.queryByRole("textbox", { name: "Criterion 1" })).toBeNull());
	});

	it("does not sync a work item without a number", () => {
		const sync = vi.fn();
		useApi({ syncAzureDevOpsTaskAC: sync });
		setup(withCriteria(["One"], { azureDevOpsIdentifier: "ADO-" }));
		fireEvent.click(screen.getByRole("button", { name: "Sync from Azure DevOps" }));
		expect(sync).not.toHaveBeenCalled();
	});
});

describe("TaskMetadata: the extra note", () => {
	it("says the note is saved once the task carries it", async () => {
		const task = makeTask({ metadata: { extraNote: "Short" } } as Partial<Task>);
		const { rerender } = setup(task);
		const note = screen.getByRole("textbox", { name: "Additional notes" });
		fireEvent.change(note, { target: { value: "Short and clear" } });
		expect(screen.getByText("Saved into requirements.json as additional_context.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Save note" }));
		await waitFor(() => expect(persist).toHaveBeenCalledWith("t1", { metadata: { extraNote: "Short and clear" } }));
		rerender(<TaskMetadata task={makeTask({ metadata: { extraNote: "Short and clear" } } as Partial<Task>)} editable />);
		expect(await screen.findByText("Saved.")).toBeInTheDocument();
	});
});
