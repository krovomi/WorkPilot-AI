/**
 * The project half of Settings: the page each section routes to, the guard on
 * an uninitialised project, the hook handed to the dialog, and the imports.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../../shared/types";
import type { UseProjectSettingsReturn } from "../../project-settings/hooks/useProjectSettings";
import { type ProjectSettingsSection, ProjectSettingsContent } from "../ProjectSettingsContent";

const page = vi.hoisted(
	() =>
		(name: string) =>
		(props: Record<string, unknown>) => (
			<div data-testid={`page-${name}`}>
				{typeof props.onOpenLinearImport === "function" && (
					<button type="button" onClick={props.onOpenLinearImport as () => void}>
						import from linear
					</button>
				)}
				{typeof props.onOpenAzureDevOpsImport === "function" && (
					<button type="button" onClick={props.onOpenAzureDevOpsImport as () => void}>
						import from azure
					</button>
				)}
			</div>
		),
);

vi.mock("../../project-settings/GeneralSettings", () => ({ GeneralSettings: page("general") }));
vi.mock("../CapturesSettings", () => ({ CapturesSettings: page("captures") }));
vi.mock("../integrations/AutomationsIntegration", () => ({ AutomationsIntegration: page("automations") }));
vi.mock("../integrations/BoardMcpIntegration", () => ({ BoardMcpIntegration: page("board-mcp") }));
vi.mock("../integrations/AzureDevOpsIntegration", () => ({ AzureDevOpsIntegration: page("azure-devops") }));
vi.mock("../integrations/BitbucketIntegration", () => ({ BitbucketIntegration: page("bitbucket") }));
vi.mock("../integrations/ChannelNotificationsIntegration", () => ({
	ChannelNotificationsIntegration: page("teams"),
}));
vi.mock("../integrations/CICDPipelineIntegration", () => ({ CICDPipelineIntegration: page("cicd") }));
vi.mock("../integrations/GitHubIntegration", () => ({ GitHubIntegration: page("github") }));
vi.mock("../integrations/GitLabIntegration", () => ({ GitLabIntegration: page("gitlab") }));
vi.mock("../integrations/FigmaIntegration", () => ({ FigmaIntegration: page("figma") }));
vi.mock("../integrations/JiraIntegration", () => ({ JiraIntegration: page("jira") }));
vi.mock("../integrations/LinearIntegration", () => ({ LinearIntegration: page("linear") }));

type ImportProps = {
	open: boolean;
	onImportComplete: (result?: { imported: number }) => unknown;
};
vi.mock("../../LinearTaskImportModal", () => ({
	LinearTaskImportModal: (props: ImportProps) =>
		props.open ? (
			<div>
				<button type="button" onClick={() => props.onImportComplete({ imported: 2 })}>
					linear imported two
				</button>
				<button type="button" onClick={() => props.onImportComplete({ imported: 0 })}>
					linear imported none
				</button>
			</div>
		) : null,
}));
vi.mock("../../azure-devops-import", () => ({
	AzureDevOpsImportModal: (props: ImportProps) =>
		props.open ? (
			<button type="button" onClick={() => props.onImportComplete()}>
				azure imported
			</button>
		) : null,
}));

const loadTasks = vi.fn();
vi.mock("../../../stores/task-store", () => ({ loadTasks: (id: string) => loadTasks(id) }));

let hook: UseProjectSettingsReturn;
vi.mock("../../project-settings/hooks/useProjectSettings", async () => {
	const { useState } = await import("react");
	return {
		useProjectSettings: () => {
			const [linear, setLinear] = useState(false);
			const [azure, setAzure] = useState(false);
			return {
				...hook,
				showLinearImportModal: linear,
				setShowLinearImportModal: setLinear,
				showAzureDevOpsImportModal: azure,
				setShowAzureDevOpsImportModal: setAzure,
			};
		},
	};
});

function makeHook(): UseProjectSettingsReturn {
	return {
		settings: {},
		error: "general error",
		envError: null,
		isSaving: false,
		handleSave: vi.fn(),
	} as unknown as UseProjectSettingsReturn;
}

const project = { id: "p1", name: "Shop", path: "/p1", autoBuildPath: ".workpilot" } as Project;

function show(section: ProjectSettingsSection, props: Partial<{ project: Project; isOpen: boolean }> = {}) {
	const onHookReady = vi.fn();
	const view = render(
		<ProjectSettingsContent
			project={"project" in props ? props.project : project}
			activeSection={section}
			isOpen={props.isOpen ?? true}
			onHookReady={onHookReady}
		/>,
	);
	return { ...view, onHookReady };
}

beforeEach(() => {
	vi.clearAllMocks();
	hook = makeHook();
});

describe("ProjectSettingsContent", () => {
	it("asks for a project when none is selected", () => {
		show("general", { project: undefined });
		expect(screen.getByText("No Project Selected")).toBeInTheDocument();
	});

	it.each<ProjectSettingsSection>([
		"general",
		"captures",
		"linear",
		"github",
		"gitlab",
		"bitbucket",
		"azure-devops",
		"cicd",
		"automations",
		"board-mcp",
		"jira",
		"figma",
		"teams",
	])("routes %s to its page", (section) => {
		show(section);
		expect(screen.getByTestId(`page-${section}`)).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("general error");
	});

	it("routes an unknown section to nothing", () => {
		show("nope" as ProjectSettingsSection);
		expect(screen.queryByTestId(/^page-/)).not.toBeInTheDocument();
	});

	it.each<ProjectSettingsSection>(["captures", "linear", "jira", "teams"])(
		"asks to initialise the project before %s",
		(section) => {
			show(section, { project: { ...project, autoBuildPath: "" } });
			expect(screen.queryByTestId(`page-${section}`)).not.toBeInTheDocument();
			expect(screen.getByText(/^Initialize WorkPilot AI first to configure /)).toBeInTheDocument();
		},
	);

	it("refuses the board MCP for a server project", () => {
		show("board-mcp", { project: { ...project, remote: { serverUrl: "x" } } as unknown as Project });
		expect(screen.queryByTestId("page-board-mcp")).not.toBeInTheDocument();
	});

	it("hands the dialog a view that always reads the latest hook, and withdraws it", () => {
		const { onHookReady, rerender, unmount } = show("general");
		const proxy = onHookReady.mock.calls[0][0] as UseProjectSettingsReturn;
		const keys = Object.keys(proxy) as (keyof UseProjectSettingsReturn)[];
		expect(keys.length).toBeGreaterThan(40);
		hook = { ...makeHook(), error: "newer" } as UseProjectSettingsReturn;
		for (const key of keys) {
			if (!(key in hook)) (hook as unknown as Record<string, unknown>)[key] = `value of ${String(key)}`;
		}
		rerender(
			<ProjectSettingsContent project={project} activeSection="general" isOpen onHookReady={onHookReady} />,
		);
		for (const key of keys) {
			// The import dialogs' state lives in the component's own hook render.
			if (/LinearImportModal|AzureDevOpsImportModal/.test(String(key))) {
				expect(proxy[key]).toBeDefined();
				continue;
			}
			expect(proxy[key]).toBe(hook[key]);
		}
		unmount();
		expect(onHookReady).toHaveBeenLastCalledWith(null);
	});

	it("hands nothing while closed", () => {
		const { onHookReady } = show("general", { isOpen: false });
		expect(onHookReady).not.toHaveBeenCalledWith(expect.anything());
	});

	it("refreshes the board after an import that brought tasks", async () => {
		show("linear");
		fireEvent.click(screen.getByText("import from linear"));
		await act(async () => fireEvent.click(screen.getByText("linear imported none")));
		expect(loadTasks).not.toHaveBeenCalled();
		await act(async () => fireEvent.click(screen.getByText("linear imported two")));
		expect(loadTasks).toHaveBeenCalledWith("p1");
	});

	it("refreshes the board after an Azure DevOps import", () => {
		show("azure-devops");
		fireEvent.click(screen.getByText("import from azure"));
		fireEvent.click(screen.getByText("azure imported"));
		expect(loadTasks).toHaveBeenCalledWith("p1");
	});
});
