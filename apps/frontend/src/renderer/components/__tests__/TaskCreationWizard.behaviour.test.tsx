/**
 * @vitest-environment jsdom
 */
/**
 * The task creation wizard around its form: every field it was given ends up
 * in the created task's metadata, an `@` typed in the description opens the
 * file search and the file picked replaces it, a file dropped is inserted where
 * the cursor is, a phone app's setup tasks block the new one, and the form
 * cannot be closed or created while a dictation is still being written.
 *
 * The form fields are their own component, with their own tests: here they are
 * a double that hands its callbacks to the test.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode, RefObject } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskDraft } from "../../../shared/types";
import { useProjectStore } from "../../stores/project-store";
import { useSettingsStore } from "../../stores/settings-store";
import { clearDraft, loadDraft, saveDraft, useTaskStore } from "../../stores/task-store";
import { TaskCreationWizard } from "../TaskCreationWizard";

type FieldProps = Record<string, unknown> & {
	description: string;
	descriptionRef: RefObject<HTMLTextAreaElement | null>;
	onDescriptionChange: (value: string) => void;
	error: string | null;
	children?: ReactNode;
};

const h = vi.hoisted(() => ({
	fields: null as unknown as FieldProps,
	extras: null as unknown as { onCriteriaChange: (drafts: { id: string; text: string }[]) => void; onExtraNoteChange: (v: string) => void },
	attachRef: true,
	mobileSetup: { plan: null, profile: null } as { plan: unknown; profile: unknown },
	createMobileSetup: vi.fn(),
}));

vi.mock("../task-form/TaskFormFields", () => ({
	TaskFormFields: (props: FieldProps) => {
		h.fields = props;
		return (
			<div>
				<textarea
					aria-label="description"
					ref={h.attachRef ? props.descriptionRef : undefined}
					value={props.description}
					onChange={(e) => props.onDescriptionChange(e.target.value)}
				/>
				{props.error && <p role="alert">{props.error}</p>}
				<span data-testid="classification">{String(props.showClassification)}</span>
				{props.children}
			</div>
		);
	},
}));

vi.mock("../task-form/TaskCreationExtras", () => ({
	TaskCreationExtras: (props: typeof h.extras) => {
		h.extras = props;
		return null;
	},
}));

vi.mock("../FileAutocomplete", () => ({
	FileAutocomplete: ({ query, onSelect, onClose }: { query: string; onSelect: (f: string) => void; onClose: () => void }) => (
		<div data-testid="autocomplete">
			<span>{`query:${query}`}</span>
			<button type="button" onClick={() => onSelect("src/deep/index.ts")}>
				pick
			</button>
			<button type="button" onClick={onClose}>
				dismiss
			</button>
		</div>
	),
}));

vi.mock("../TaskFileExplorerDrawer", () => ({
	TaskFileExplorerDrawer: ({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) =>
		isOpen ? (
			<button type="button" onClick={onClose}>
				close explorer
			</button>
		) : null,
}));

vi.mock("../task-form/useMobileSetup", () => ({
	useMobileSetup: () => h.mobileSetup,
}));

vi.mock("../../lib/mobile-setup", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/mobile-setup")>()),
	createMobileSetup: h.createMobileSetup,
}));

const api = {
	createTask: vi.fn(),
	getGitBranchesWithInfo: vi.fn(),
	getProjectEnv: vi.fn(),
	detectMainBranch: vi.fn(),
};

function renderWizard(projects = [{ id: "p1", name: "Repo", path: "/repo", settings: {} }]) {
	useProjectStore.setState({ projects: projects as never });
	const onOpenChange = vi.fn();
	const view = render(<TaskCreationWizard projectId="p1" open onOpenChange={onOpenChange} />);
	return { ...view, onOpenChange };
}

const textarea = () => screen.getByLabelText("description") as HTMLTextAreaElement;
const createButton = () => screen.getByRole("button", { name: "Create Task" });
const metadata = () => api.createTask.mock.calls[0][3];

function type(value: string) {
	fireEvent.change(textarea(), { target: { value } });
}

beforeEach(() => {
	vi.clearAllMocks();
	h.attachRef = true;
	h.mobileSetup = { plan: null, profile: null };
	Object.assign(globalThis.electronAPI, api);
	clearDraft("p1");
	api.createTask.mockImplementation(async (projectId: string, title: string, desc: string, meta: unknown) => ({
		success: true,
		data: { id: "t-new", projectId, title, description: desc, metadata: meta, status: "backlog", subtasks: [], logs: [] },
	}));
	api.getGitBranchesWithInfo.mockResolvedValue({ success: true, data: [] });
	api.getProjectEnv.mockResolvedValue({ success: true, data: { defaultBranch: "develop" } });
	api.detectMainBranch.mockResolvedValue({ success: true, data: "main" });
	useTaskStore.setState({ tasks: [] });
});

describe("what the task is created with", () => {
	it("writes every field the form was given into the metadata", async () => {
		renderWizard();
		await waitFor(() => expect(api.getProjectEnv).toHaveBeenCalled());
		const image = { id: "i1", filename: "shot.png", mimeType: "image/png", size: 3, data: "AAA" };
		act(() => {
			(h.fields.onCategoryChange as (v: string) => void)("feature");
			(h.fields.onPriorityChange as (v: string) => void)("high");
			(h.fields.onComplexityChange as (v: string) => void)("large");
			(h.fields.onImpactChange as (v: string) => void)("medium");
			(h.fields.onImagesChange as (v: unknown[]) => void)([image]);
			(h.fields.onRequireReviewChange as (v: boolean) => void)(true);
			(h.fields.onTddModeChange as (v: boolean) => void)(true);
			(h.fields.onAutoSplitChange as (v: unknown) => void)({ noSplit: true, maxLines: "" });
			(h.fields.onVerifyWindowChange as (v: string) => void)("  Main window ");
			(h.fields.onVerifyScenarioChange as (v: string) => void)(" open, click ");
			(h.fields.onContextPolicyChange as (v: unknown) => void)({ mode: "compact", thresholdPct: 70, prepareHandoff: false });
			(h.fields.onMobileTargetsChange as (v: string[]) => void)(["ios"]);
			(h.fields.onTestPlacementChange as (v: string) => void)("local");
			h.extras.onCriteriaChange([
				{ id: "c1", text: "- the button logs out" },
				{ id: "c2", text: "   " },
			]);
			h.extras.onExtraNoteChange("  keep the style ");
		});
		type("Add a logout button");
		fireEvent.click(createButton());
		await waitFor(() => expect(api.createTask).toHaveBeenCalled());
		expect(metadata()).toMatchObject({
			category: "feature",
			priority: "high",
			complexity: "large",
			impact: "medium",
			attachedImages: [image],
			requireReviewBeforeCoding: true,
			tddMode: true,
			noSplit: true,
			verifyWindow: "Main window",
			verifyScenario: "open, click",
			contextPolicy: { mode: "compact", thresholdPct: 70, prepareHandoff: false },
			mobileTargets: ["ios"],
			testPlacement: "local",
			acceptanceCriteria: ["the button logs out"],
			extraNote: "keep the style",
			baseBranch: "develop",
		});
		expect(metadata().verifyLoop).toBeUndefined();
	});

	it("stores an explicit verify-off and a split ceiling, without the window it no longer uses", async () => {
		renderWizard();
		act(() => {
			(h.fields.onVerifyLoopChange as (v: boolean) => void)(false);
			(h.fields.onVerifyWindowChange as (v: string) => void)("Main window");
			(h.fields.onAutoSplitChange as (v: unknown) => void)({ noSplit: false, maxLines: "300" });
		});
		type("Do it");
		fireEvent.click(createButton());
		await waitFor(() => expect(api.createTask).toHaveBeenCalled());
		expect(metadata().verifyLoop).toBe(false);
		expect(metadata()).toMatchObject({ splitMaxLines: 300 });
		expect(metadata().noSplit).toBeUndefined();
		expect(metadata().verifyWindow).toBeUndefined();
		expect(metadata().contextPolicy).toBeUndefined();
		expect(metadata().acceptanceCriteria).toBeUndefined();
	});

	it("keeps the profile picked in the draft when closed", () => {
		const { onOpenChange } = renderWizard();
		act(() => (h.fields.onProfileChange as (a: string, b: string, c: string) => void)("quick", "haiku", "low"));
		type("Later");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(loadDraft("p1")).toMatchObject({ profileId: "quick", model: "haiku", thinkingLevel: "low" });
	});

	it("falls back on the automatic profile when the one in Settings is gone", () => {
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedAgentProfile: "removed" } }));
		renderWizard();
		expect(h.fields.profileId).toBe("removed");
		expect(h.fields.model).toBeTruthy();
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedAgentProfile: "auto" } }));
	});

	it("opens a draft with a classification on the classification fields", async () => {
		saveDraft({ ...(emptyDraft()), description: "Typed", category: "bug_fix" } as TaskDraft);
		renderWizard();
		expect(await screen.findByText("Draft restored")).toBeInTheDocument();
		expect(screen.getByTestId("classification")).toHaveTextContent("true");
	});
});

describe("file mentions", () => {
	it("opens the file search on an @ and replaces the query by the file picked", async () => {
		renderWizard();
		type("Fix @src/de");
		expect(screen.getByText("query:src/de")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "pick" }));
		expect(textarea().value).toBe("Fix @src/deep/index.ts");
		expect(screen.queryByTestId("autocomplete")).toBeNull();
		await waitFor(() => expect(textarea().selectionStart).toBe("Fix @src/deep/index.ts".length));
		expect(document.activeElement).toBe(textarea());
	});

	it("closes the file search when the @ is gone or dismissed", () => {
		renderWizard();
		type("@a");
		fireEvent.click(screen.getByRole("button", { name: "dismiss" }));
		expect(screen.queryByTestId("autocomplete")).toBeNull();
		type("@b");
		expect(screen.getByTestId("autocomplete")).toBeInTheDocument();
		type("@b done");
		expect(screen.queryByTestId("autocomplete")).toBeNull();
	});

	it("inserts a dropped file where the cursor is and closes the search", async () => {
		renderWizard();
		type("See @x");
		textarea().setSelectionRange(3, 3);
		act(() =>
			(h.fields.onFileReferenceDrop as (r: string, d: unknown) => void)("ignored text", {
				name: "lib/b.ts",
				path: "/repo/lib/b.ts",
				isDirectory: false,
			}),
		);
		expect(textarea().value).toBe("See@lib/b.ts  @x");
		expect(screen.queryByTestId("autocomplete")).toBeNull();
		await waitFor(() => expect(textarea().selectionStart).toBe(3 + "@lib/b.ts".length + 1));
	});

	it("appends a dropped file when the description field is not there", () => {
		h.attachRef = false;
		renderWizard();
		type("See");
		act(() =>
			(h.fields.onFileReferenceDrop as (r: string, d: unknown) => void)("", { name: "a.ts", path: "/repo/a.ts", isDirectory: false }),
		);
		expect(textarea().value).toBe("See @a.ts ");
		act(() =>
			(h.fields.onFileReferenceDrop as (r: string, d: unknown) => void)("", { name: "b.ts", path: "/repo/b.ts", isDirectory: false }),
		);
		expect(textarea().value).toBe("See @a.ts @b.ts ");
	});

	it("adds mentions to the files already referenced, once each", async () => {
		saveDraft({
			...emptyDraft(),
			description: "Use @kept.ts and @new.ts",
			referencedFiles: [{ id: "f1", path: "kept.ts", name: "kept.ts", isDirectory: false, addedAt: new Date() }],
		} as TaskDraft);
		renderWizard();
		await screen.findByText("Draft restored");
		fireEvent.click(createButton());
		await waitFor(() => expect(api.createTask).toHaveBeenCalled());
		expect(metadata().referencedFiles.map((f: { path: string }) => f.path)).toEqual(["kept.ts", "new.ts"]);
	});
});

describe("around the form", () => {
	it("closes the file explorer from the drawer", () => {
		renderWizard();
		fireEvent.click(screen.getByRole("button", { name: "Browse Files" }));
		fireEvent.click(screen.getByRole("button", { name: "close explorer" }));
		expect(screen.getByRole("button", { name: "Browse Files" })).toBeInTheDocument();
	});

	it("fetches nothing and offers no file explorer without a project path", () => {
		renderWizard([]);
		expect(api.getGitBranchesWithInfo).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Browse Files" })).toBeNull();
	});

	it("cannot be closed nor created while a dictation is being written", () => {
		const { onOpenChange } = renderWizard();
		type("Dictated");
		act(() => (h.fields.onDictationPendingChange as (v: boolean) => void)(true));
		expect(createButton()).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(screen.getByRole("alert").textContent).toBeTruthy();
	});
});

describe("a phone app's setup", () => {
	it("creates the setup tasks first and blocks the new task on them", async () => {
		h.mobileSetup = { plan: { platforms: [] }, profile: { kind: "none" } };
		h.createMobileSetup.mockResolvedValue(["setup-1", "setup-2"]);
		renderWizard();
		type("Ship the phone screen");
		fireEvent.click(createButton());
		await waitFor(() => expect(api.createTask).toHaveBeenCalled());
		expect(h.createMobileSetup).toHaveBeenCalledWith(
			{ platforms: [] },
			{ kind: "none" },
			"p1",
			expect.objectContaining({ provider: "anthropic" }),
			expect.any(Function),
			expect.any(Function),
		);
		expect(metadata().blockedBy).toEqual(["setup-1", "setup-2"]);
	});

	it("says why nothing was created when the setup fails", async () => {
		h.mobileSetup = { plan: { platforms: [] }, profile: { kind: "none" } };
		h.createMobileSetup.mockRejectedValueOnce(new Error("no device profile"));
		const { onOpenChange } = renderWizard();
		type("Ship");
		fireEvent.click(createButton());
		expect(await screen.findByRole("alert")).toHaveTextContent("no device profile");

		h.createMobileSetup.mockRejectedValueOnce("odd");
		fireEvent.click(createButton());
		await waitFor(() => expect(screen.getByRole("alert")).not.toHaveTextContent("no device profile"));
		expect(screen.getByRole("alert").textContent).toBeTruthy();
		expect(api.createTask).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});

function emptyDraft(): Partial<TaskDraft> {
	return {
		projectId: "p1",
		title: "",
		description: "",
		category: "",
		priority: "",
		complexity: "",
		impact: "",
		profileId: "auto",
		model: "",
		thinkingLevel: "",
		images: [],
		referencedFiles: [],
		savedAt: new Date(),
	};
}
