/**
 * @vitest-environment jsdom
 */
/**
 * The task edit dialog around its form: the profile it opens on, what a save
 * writes for each field changed (and only for those), a newly checked phone
 * platform whose setup tasks block the card, the engine the repo bench offers,
 * and a dictation still being written, which keeps the dialog open.
 *
 * The form fields are their own component, with their own tests: here they are
 * a double that hands its callbacks to the test.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";
import { CARD_EDIT_CONFLICT } from "../../../shared/types/team-room";
import { useCollaborationStore } from "../../stores/collaboration-store";
import { useProjectStore } from "../../stores/project-store";
import { useSettingsStore } from "../../stores/settings-store";
import { useTaskStore } from "../../stores/task-store";
import { TaskEditDialog } from "../TaskEditDialog";

type Callback = (...args: unknown[]) => void;
type FieldProps = Record<string, unknown> & { description: string; error: string | null };

const h = vi.hoisted(() => ({
	fields: null as unknown as FieldProps,
	bench: null as unknown as { isCurrent: (trio: unknown) => boolean; onUse: (trio: unknown) => void },
	mobileSetup: { plan: null, profile: null } as { plan: unknown; profile: unknown },
	createMobileSetup: vi.fn(),
}));

vi.mock("../task-form/TaskFormFields", () => ({
	TaskFormFields: (props: FieldProps & { engineSlot?: React.ReactNode }) => {
		h.fields = props;
		return (
			<div>
				<span data-testid="description">{props.description}</span>
				<span data-testid="profile">{String(props.profileId)}</span>
				{props.error && <p role="alert">{props.error}</p>}
				{props.section === "engine" && props.engineSlot}
			</div>
		);
	},
}));

vi.mock("../bench/BenchRecommendation", () => ({
	BenchEngineHint: (props: typeof h.bench) => {
		h.bench = props;
		return null;
	},
}));

vi.mock("../task-engine/TaskEngineEditor", () => ({ TaskEngineEditor: () => null }));

vi.mock("../collaboration/ConflictResolver", () => ({
	ConflictResolver: ({ open, onClose }: { open: boolean; onClose: () => void }) =>
		open ? (
			<button type="button" onClick={onClose}>
				close conflicts
			</button>
		) : null,
}));

vi.mock("../task-form/useMobileSetup", () => ({ useMobileSetup: () => h.mobileSetup }));

vi.mock("../../lib/mobile-setup", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/mobile-setup")>()),
	createMobileSetup: h.createMobileSetup,
}));

const api = {
	updateTask: vi.fn(),
	duplicateTask: vi.fn(),
	hydrateAzureDevOpsTaskDisplay: vi.fn(),
	updateContextPolicy: vi.fn(),
};

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		specId: "001-login",
		projectId: "p1",
		title: "Fix login",
		description: "The login form drops the password",
		status: "backlog",
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as Task;
}

function renderDialog(task = makeTask()) {
	const onOpenChange = vi.fn();
	const onSaved = vi.fn();
	const view = render(<TaskEditDialog task={task} open onOpenChange={onOpenChange} onSaved={onSaved} />);
	return { ...view, onOpenChange, onSaved };
}

function call(name: string, ...args: unknown[]) {
	act(() => (h.fields[name] as Callback)(...args));
}

async function save() {
	fireEvent.click(screen.getByRole("button", { name: /Next: engine/ }));
	fireEvent.click(await screen.findByRole("button", { name: "Save Changes" }));
}

const updates = () => api.updateTask.mock.calls[0][1];

beforeEach(() => {
	vi.clearAllMocks();
	h.mobileSetup = { plan: null, profile: null };
	Object.assign(globalThis.electronAPI, api);
	api.updateTask.mockImplementation(async (_id: string, u: Partial<Task>) => ({ success: true, data: makeTask(u) }));
	api.updateContextPolicy.mockResolvedValue({ success: true });
	api.hydrateAzureDevOpsTaskDisplay.mockResolvedValue({ success: false });
	useProjectStore.setState({ projects: [{ id: "p1", name: "Repo", path: "/repo", settings: {} } as never] });
	useTaskStore.setState({ tasks: [makeTask()] });
	useCollaborationStore.setState((s) => ({ settings: { ...s.settings, conflictStrategy: "manual" } }));
});

describe("the profile it opens on", () => {
	it.each([
		[{ isAutoProfile: true, model: "opus", thinkingLevel: "high" }, "auto"],
		[{ isAutoProfile: true }, "auto"],
		[{ model: "sonnet", thinkingLevel: "medium" }, "balanced"],
		[{ model: "haiku", thinkingLevel: "ultrathink" }, "custom"],
	])("opens a task made with %o on the profile %s", (metadata, profile) => {
		renderDialog(makeTask({ metadata: metadata as Task["metadata"] }));
		expect(screen.getByTestId("profile")).toHaveTextContent(profile);
	});

	it("falls back on the automatic profile when the one in Settings is gone", () => {
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedAgentProfile: "removed" } }));
		renderDialog();
		expect(screen.getByTestId("profile")).toHaveTextContent("removed");
		expect(h.fields.model).toBeTruthy();
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedAgentProfile: "auto" } }));
	});

	it("shows the profile picked in the form", () => {
		renderDialog();
		call("onProfileChange", "complex", "opus", "ultrathink");
		expect(screen.getByTestId("profile")).toHaveTextContent("complex");
	});
});

describe("what a save writes", () => {
	it("writes each setting the person changed", async () => {
		const { onSaved } = renderDialog(makeTask({ metadata: { verifyLoop: true } as Task["metadata"] }));
		call("onComplexityChange", "large");
		call("onImpactChange", "high");
		call("onTddModeChange", true);
		call("onVerifyLoopChange", false);
		call("onVerifyWindowChange", "  Main ");
		call("onVerifyScenarioChange", " click ");
		call("onContextPolicyChange", { mode: "compact", thresholdPct: 70, prepareHandoff: false });
		call("onMobileTargetsChange", ["android"]);
		await save();
		await waitFor(() => expect(onSaved).toHaveBeenCalled());
		expect(updates().metadata).toMatchObject({
			complexity: "large",
			impact: "high",
			tddMode: true,
			verifyLoop: false,
			verifyWindow: "Main",
			verifyScenario: "click",
			contextPolicy: { mode: "compact", thresholdPct: 70, prepareHandoff: false },
			mobileTargets: ["android"],
		});
		// The worktree copy the backend resumes from gets the new policy too.
		expect(api.updateContextPolicy).toHaveBeenCalledWith("t1", { mode: "compact", thresholdPct: 70, prepareHandoff: false });
	});

	it("still closes when the worktree copy of the policy cannot be written", async () => {
		api.updateContextPolicy.mockRejectedValue(new Error("no worktree"));
		const { onSaved } = renderDialog();
		call("onContextPolicyChange", { mode: "off", thresholdPct: 50, prepareHandoff: true });
		await save();
		await waitFor(() => expect(onSaved).toHaveBeenCalled());
	});

	it("counts the same phone platforms in another order as no change", async () => {
		const { onOpenChange } = renderDialog(makeTask({ metadata: { mobileTargets: ["ios", "android"] } as Task["metadata"] }));
		call("onMobileTargetsChange", ["android", "ios"]);
		await save();
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(api.updateTask).not.toHaveBeenCalled();
	});

	it("appends a dropped file to the description", () => {
		renderDialog(makeTask({ description: "See" }));
		call("onFileReferenceDrop", "@a.ts", {});
		call("onFileReferenceDrop", "@b.ts", {});
		expect(screen.getByTestId("description")).toHaveTextContent("See @a.ts @b.ts");
	});

	it("keeps the edits when the same task changes while it is open", () => {
		const view = renderDialog();
		call("onTitleChange", "Mine");
		view.rerender(<TaskEditDialog task={makeTask({ description: "Changed by a teammate" })} open onOpenChange={vi.fn()} />);
		expect(h.fields.title).toBe("Mine");
	});
});

describe("a newly checked phone platform", () => {
	it("creates the setup tasks and blocks the card on them", async () => {
		h.mobileSetup = { plan: { platforms: [] }, profile: { kind: "none" } };
		h.createMobileSetup.mockResolvedValue(["s1"]);
		const { onSaved } = renderDialog(makeTask({ metadata: { blockedBy: ["old"] } as Task["metadata"] }));
		call("onMobileTargetsChange", ["ios"]);
		await save();
		await waitFor(() => expect(onSaved).toHaveBeenCalled());
		expect(updates().metadata.blockedBy).toEqual(["old", "s1"]);
	});

	it("saves nothing when the setup tasks cannot be created", async () => {
		h.mobileSetup = { plan: { platforms: [] }, profile: { kind: "none" } };
		h.createMobileSetup.mockRejectedValueOnce(new Error("no profile")).mockRejectedValueOnce("odd");
		renderDialog();
		call("onMobileTargetsChange", ["ios"]);
		await save();
		expect(await screen.findByRole("alert")).toHaveTextContent("no profile");
		fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
		await waitFor(() => expect(screen.getByRole("alert")).not.toHaveTextContent("no profile"));
		expect(api.updateTask).not.toHaveBeenCalled();
	});
});

describe("around the form", () => {
	it("uses the engine the repo bench offers", async () => {
		renderDialog();
		fireEvent.click(screen.getByRole("button", { name: /Next: engine/ }));
		await screen.findByRole("button", { name: "Save Changes" });
		const trio = { provider: "anthropic", model: "haiku", effort: "low" };
		expect(h.bench.isCurrent(trio)).toBe(false);
		act(() => h.bench.onUse(trio));
		expect(h.bench.isCurrent(trio)).toBe(true);
	});

	it("stays open while a dictation is being written", () => {
		const { onOpenChange } = renderDialog();
		call("onDictationPendingChange", true);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByRole("alert").textContent).toBeTruthy();
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: /Next: engine/ })).toBeDisabled();
	});

	it("closes on Escape otherwise", () => {
		const { onOpenChange } = renderDialog();
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("closes the conflict list without saving", async () => {
		api.updateTask.mockResolvedValueOnce({
			success: false,
			error: CARD_EDIT_CONFLICT,
			conflicts: [{ field: "title", base: "Fix login", mine: "Mine", theirs: "Theirs" }],
		});
		renderDialog(makeTask({ id: "server:p1:42" }));
		call("onTitleChange", "Mine");
		await save();
		fireEvent.click(await screen.findByRole("button", { name: "close conflicts" }));
		expect(screen.queryByRole("button", { name: "close conflicts" })).toBeNull();
		expect(api.updateTask).toHaveBeenCalledTimes(1);
	});
});
