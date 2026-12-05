/**
 * @vitest-environment jsdom
 */
/**
 * Les petits bandeaux du détail de tâche : la formule d'exécution à choisir,
 * l'avertissement « bloquée » ou « incomplète », le conflit de plan avec une
 * autre tâche, et la carte JEV qui lit le profil déjà chargé.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Project, Task } from "../../../../shared/types";
import { useFormulaMatrixStore } from "../../../stores/formula-matrix-store";
import { useProjectStore } from "../../../stores/project-store";
import {
	useWorkflowProfileStore,
	workflowProfileKey,
} from "../../../stores/workflow-profile-store";
import { TooltipProvider } from "../../ui/tooltip";
import { ExecutionFormulaBanner } from "../ExecutionFormulaBanner";
import { PlanConflictBadge } from "../PlanConflictBadge";
import { TaskJevCard } from "../TaskJevCard";
import { TaskWarnings } from "../TaskWarnings";

vi.mock("../../jev/JevStatus", () => ({
	JevStatus: (props: {
		workflow: string;
		projectId?: string;
		offline?: boolean;
		observation?: { evaluations: unknown[] } | null;
	}) => (
		<output data-testid="jev">
			{`${props.workflow}|${props.projectId}|${String(props.offline)}|${
				props.observation ? props.observation.evaluations.length : "none"
			}`}
		</output>
	),
}));

const initialFormula = useFormulaMatrixStore.getState();
const initialProjects = useProjectStore.getState();
const initialProfiles = useWorkflowProfileStore.getState();

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "task-1",
		projectId: "p1",
		title: "Port the importer",
		description: "Move it to the new API",
		status: "backlog",
		...overrides,
	} as Task;
}

afterEach(() => {
	useFormulaMatrixStore.setState(initialFormula, true);
	useProjectStore.setState(initialProjects, true);
	useWorkflowProfileStore.setState(initialProfiles, true);
});

describe("ExecutionFormulaBanner", () => {
	let openLab: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

	beforeEach(() => {
		openLab = vi.fn<(...args: unknown[]) => void>();
		useFormulaMatrixStore.setState({ openLab });
		useProjectStore.setState({
			projects: [{ id: "p1", path: "/work/app" } as Project],
		});
	});

	it("asks an imported task to pick an engine and opens the Formula Lab for it", () => {
		render(
			<ExecutionFormulaBanner
				task={makeTask({ metadata: { jiraIdentifier: "APP-7" } })}
			/>,
		);

		expect(
			screen.getByText(/Imported task — pick the provider/),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Choose engine" }));
		expect(openLab).toHaveBeenCalledWith({
			ticketId: "task-1",
			ticketTitle: "Port the importer",
			description: "Move it to the new API",
			projectPath: "/work/app",
		});
	});

	it("words a duplicated task differently and goes away when ignored", () => {
		render(
			<ExecutionFormulaBanner
				task={makeTask({ status: "queue", metadata: { duplicatedFrom: "t0" } })}
			/>,
		);

		expect(
			screen.getByText(/Duplicated task — pick the provider/),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Ignore" }));
		expect(screen.queryByText(/Duplicated task/)).not.toBeInTheDocument();
	});

	it("shows nothing for a task made by hand", () => {
		const { container } = render(<ExecutionFormulaBanner task={makeTask()} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("sums up the applied engine before the run and lets it be changed", () => {
		const task = makeTask({
			projectId: "elsewhere",
			metadata: {
				appliedFormula: {
					provider: "anthropic",
					model: "claude-sonnet",
					effort: "medium",
					expectedCostUsd: 0.42,
					successProbability: 0.8,
					appliedAt: "2026-12-01T10:00:00Z",
				},
			} as Task["metadata"],
		});
		render(<ExecutionFormulaBanner task={task} />);

		expect(screen.getByText("Engine:")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Change" }));
		expect(openLab).toHaveBeenCalledWith(
			expect.objectContaining({ ticketId: "task-1", projectPath: undefined }),
		);
	});

	it("leaves the applied engine to the board once the task runs", () => {
		const { container } = render(
			<ExecutionFormulaBanner
				task={makeTask({
					status: "in_progress",
					metadata: {
						appliedFormula: { provider: "a", model: "m", effort: "low" },
					} as Task["metadata"],
				})}
			/>,
		);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("TaskWarnings", () => {
	const progress = { completed: 0, total: 3 };

	it("shows nothing for a healthy task", () => {
		const { container } = render(
			<TaskWarnings
				isStuck={false}
				isIncomplete={false}
				isRecovering={false}
				taskProgress={progress}
				onRecover={vi.fn()}
				onResume={vi.fn()}
			/>,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("offers recovery for a stuck task, and only that warning", () => {
		const onRecover = vi.fn();
		render(
			<TaskWarnings
				isStuck
				isIncomplete
				isRecovering={false}
				taskProgress={progress}
				onRecover={onRecover}
				onResume={vi.fn()}
			/>,
		);

		expect(screen.getByText("Task Appears Stuck")).toBeInTheDocument();
		expect(screen.queryByText("Task Incomplete")).not.toBeInTheDocument();
		fireEvent.click(
			screen.getByRole("button", { name: "Recover & Restart Task" }),
		);
		expect(onRecover).toHaveBeenCalledTimes(1);
	});

	it("disables the recovery button while it runs", () => {
		render(
			<TaskWarnings
				isStuck
				isIncomplete={false}
				isRecovering
				taskProgress={progress}
				onRecover={vi.fn()}
				onResume={vi.fn()}
			/>,
		);
		expect(screen.getByRole("button", { name: "Recovering..." })).toBeDisabled();
	});

	it("offers to resume an incomplete task", () => {
		const onResume = vi.fn();
		render(
			<TaskWarnings
				isStuck={false}
				isIncomplete
				isRecovering={false}
				taskProgress={progress}
				onRecover={vi.fn()}
				onResume={onResume}
			/>,
		);

		expect(screen.getByText("Task Incomplete")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Resume Task" }));
		expect(onResume).toHaveBeenCalledTimes(1);
	});
});

describe("PlanConflictBadge", () => {
	const api = globalThis.electronAPI as unknown as Record<string, unknown>;
	let check: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		check = vi.fn();
		api.checkPlanConflicts = check;
	});
	afterEach(() => {
		delete api.checkPlanConflicts;
		vi.restoreAllMocks();
	});

	function renderBadge(task: Task) {
		return render(
			<TooltipProvider>
				<PlanConflictBadge task={task} />
			</TooltipProvider>,
		);
	}

	it("names the rival tasks and the shared files", async () => {
		check.mockResolvedValue({
			success: true,
			data: {
				totalConflictingFiles: 3,
				conflictingTasks: [
					{ taskTitle: "Login page" },
					{ taskTitle: "Session store" },
				],
			},
		});
		renderBadge(makeTask());

		const badge = await screen.findByLabelText(
			"Potential conflict: 3 shared file(s) with Login page, Session store",
		);
		expect(badge).toHaveTextContent("Conflict 2");
		expect(check).toHaveBeenCalledWith("task-1");
	});

	it("stays hidden when no other task touches the same files", async () => {
		check.mockResolvedValue({
			success: true,
			data: { totalConflictingFiles: 0, conflictingTasks: [] },
		});
		const { container } = renderBadge(makeTask());
		await waitFor(() => expect(check).toHaveBeenCalled());
		expect(container).toBeEmptyDOMElement();
	});

	it("stays hidden when the check fails or answers with an error", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		check.mockRejectedValueOnce(new Error("backend gone"));
		const { container, rerender } = renderBadge(makeTask());
		await waitFor(() =>
			expect(error).toHaveBeenCalledWith(
				"Plan conflict check failed:",
				expect.any(Error),
			),
		);
		expect(container).toBeEmptyDOMElement();

		check.mockResolvedValueOnce({ success: false, error: "no plan" });
		rerender(
			<TooltipProvider>
				<PlanConflictBadge task={makeTask({ id: "task-2" })} />
			</TooltipProvider>,
		);
		await waitFor(() => expect(check).toHaveBeenCalledWith("task-2"));
		expect(container).toBeEmptyDOMElement();
	});

	it("drops the answer for a task the panel no longer shows", async () => {
		let answerFirst: (value: unknown) => void = () => undefined;
		check.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answerFirst = resolve;
				}),
		);
		check.mockResolvedValueOnce({
			success: true,
			data: { totalConflictingFiles: 0, conflictingTasks: [] },
		});
		const { container, rerender } = renderBadge(makeTask());
		rerender(
			<TooltipProvider>
				<PlanConflictBadge task={makeTask({ id: "task-2" })} />
			</TooltipProvider>,
		);
		await waitFor(() => expect(check).toHaveBeenCalledTimes(2));

		await act(async () => {
			answerFirst({
				success: true,
				data: {
					totalConflictingFiles: 1,
					conflictingTasks: [{ taskTitle: "Old rival" }],
				},
			});
		});
		expect(container).toBeEmptyDOMElement();
	});
});

describe("TaskJevCard", () => {
	const task = makeTask({ specsPath: "/work/app/.specs/001", specId: "001" });

	function storeProfile(profile: unknown) {
		const key = workflowProfileKey({
			taskId: task.id,
			projectDir: "/work/app",
			specDir: task.specsPath,
			specId: task.specId,
		});
		useWorkflowProfileStore.setState({
			byTask: { [key]: { profile } } as never,
		});
	}

	it("passes the loaded profile's workflow, offline gate and history to JEV", () => {
		storeProfile({
			workflow: "feature",
			jev: { airgapStrict: true, observation: { evaluations: [{}, {}] } },
		});
		render(<TaskJevCard task={task} projectPath="/work/app" />);
		expect(screen.getByTestId("jev")).toHaveTextContent("feature|p1|true|2");
	});

	it("works for a profile with no JEV section", () => {
		storeProfile({ workflow: "bugfix" });
		render(<TaskJevCard task={task} projectPath="/work/app" />);
		expect(screen.getByTestId("jev")).toHaveTextContent(
			"bugfix|p1|undefined|none",
		);
	});

	it("shows nothing until a project and a profile are there", () => {
		const { container, rerender } = render(<TaskJevCard task={task} />);
		expect(container).toBeEmptyDOMElement();
		rerender(<TaskJevCard task={task} projectPath="/work/app" />);
		expect(container).toBeEmptyDOMElement();
	});
});
