/** The small settings pages: language, scheduler, team bot, project picker and the shared bits. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { AppSettings, Project } from "../../../../shared/types";
import { ProviderService } from "../../../../shared/services/providerService";
import { useProjectStore } from "../../../stores/project-store";
import { useSettingsStore } from "../../../stores/settings-store";
import { useTeamBotStore } from "../../../stores/team-bot-store";
import { EmptyProjectState } from "../common/EmptyProjectState";
import { ErrorDisplay } from "../common/ErrorDisplay";
import { LanguageSettings } from "../LanguageSettings";
import { getAllConnectors } from "../multiconnector/utils";
import { ProjectSelector } from "../ProjectSelector";
import { SchedulerSettings } from "../SchedulerSettings";
import { TeamBotSettings } from "../TeamBotSettings";
import { pick, selects } from "./select-stub";

vi.mock("../../ui/select", () => import("./select-stub"));

const removeProject = vi.fn();
vi.mock("../../../stores/project-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/project-store")>()),
	removeProject: (id: string) => removeProject(id),
}));

vi.mock("../../AddProjectModal", () => ({
	AddProjectModal: (props: {
		open: boolean;
		onProjectAdded: (project: Project, needsInit: boolean) => void;
	}) =>
		props.open ? (
			<button
				type="button"
				onClick={() => props.onProjectAdded({ id: "new" } as Project, true)}
			>
				add the project
			</button>
		) : null,
}));

afterEach(async () => {
	await i18n.changeLanguage("en");
});

describe("LanguageSettings", () => {
	it("switches the interface language at once and keeps it in the draft", async () => {
		const change = vi.fn();
		render(<LanguageSettings settings={{} as AppSettings} onSettingsChange={change} />);
		const english = screen.getByRole("button", { name: /English/ });
		expect(english.className).toContain("border-primary");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Français/ })));
		expect(change).toHaveBeenCalledWith({ language: "fr" });
		expect(useSettingsStore.getState().settings.language).toBe("fr");
		expect(i18n.language).toBe("fr");
	});
});

describe("SchedulerSettings", () => {
	it("lists the scheduled tasks and chains, and toggles its own controls", () => {
		render(<SchedulerSettings />);
		expect(screen.getAllByText("Scheduled Tasks").length).toBeGreaterThan(0);
		expect(screen.getAllByText("0 3 * * 1")).toHaveLength(2);
		expect(screen.getByText("paused")).toBeInTheDocument();
		expect(screen.getByText("Lint").className).toContain("text-primary");
		expect(screen.getByText("Deploy").className).toContain("text-muted-foreground");

		const slider = screen.getByRole("slider");
		fireEvent.change(slider, { target: { value: "60" } });
		expect(screen.getByText("60s")).toBeInTheDocument();
	});

	it("turns auto-start off and on", () => {
		const view = render(<SchedulerSettings />);
		const toggle = view.container.querySelector("button.rounded-full") as HTMLElement;
		expect(toggle.className).toContain("bg-primary");
		fireEvent.click(toggle);
		expect(toggle.className).toContain("bg-muted-foreground/30");
	});
});

describe("TeamBotSettings", () => {
	const load = vi.fn();
	const sendTest = vi.fn();
	const setConfig = vi.fn();

	beforeEach(() => {
		vi.clearAllMocks();
		useTeamBotStore.setState({
			config: { kind: "slack", webhook_url: "", enabled: false } as never,
			testing: false,
			lastResult: null,
			lastError: null,
			load,
			sendTest,
			setConfig,
		});
	});

	it("loads the configuration and edits the platform, webhook and switch", () => {
		render(<TeamBotSettings />);
		expect(load).toHaveBeenCalled();
		expect(screen.getByRole("button", { name: /Send test message/ })).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Microsoft Teams" }));
		expect(setConfig).toHaveBeenCalledWith({ kind: "teams" });
		fireEvent.change(screen.getByLabelText("Webhook URL"), {
			target: { value: "https://hooks.slack.com/services/x" },
		});
		expect(setConfig).toHaveBeenCalledWith({
			webhook_url: "https://hooks.slack.com/services/x",
		});
		fireEvent.click(screen.getByRole("switch"));
		expect(setConfig).toHaveBeenCalledWith({ enabled: true });
	});

	it("sends a test and reports its outcome", () => {
		useTeamBotStore.setState({
			config: { kind: "teams", webhook_url: "https://x.webhook.office.com/a", enabled: true } as never,
			lastResult: "ok",
		});
		const view = render(<TeamBotSettings />);
		expect(screen.getByText("Delivered")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /Send test message/ }));
		expect(sendTest).toHaveBeenCalled();

		act(() => useTeamBotStore.setState({ lastResult: "error", lastError: "404" }));
		expect(screen.getByRole("alert")).toHaveTextContent("404");
		act(() => useTeamBotStore.setState({ lastError: null, testing: true }));
		expect(screen.getByRole("alert")).toHaveTextContent("Delivery failed");
		expect(screen.getByText("Sending…")).toBeInTheDocument();
		view.unmount();
	});

	it("treats a missing enabled flag as off", () => {
		useTeamBotStore.setState({ config: { kind: "slack", webhook_url: "" } as never });
		render(<TeamBotSettings />);
		expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
	});
});

describe("ProjectSelector", () => {
	const projects = [
		{ id: "a", name: "Shop", path: "/work/shop" },
		{ id: "b", name: "Blog", path: "/work/blog" },
	] as Project[];

	beforeEach(() => {
		vi.clearAllMocks();
		useProjectStore.setState({ projects });
	});

	it("picks, clears and removes a project, and shows the picked path", async () => {
		const change = vi.fn();
		const view = render(<ProjectSelector selectedProjectId="a" onProjectChange={change} />);
		expect(screen.getByText("/work/shop")).toBeInTheDocument();
		const [select] = selects(view.container);
		act(() => pick(select, "b"));
		expect(change).toHaveBeenCalledWith("b");

		const trash = view.container.querySelectorAll("button:not([data-option])");
		fireEvent.pointerDown(trash[0]);
		await act(async () => fireEvent.click(trash[0]));
		expect(removeProject).toHaveBeenCalledWith("a");
	});

	it("says there are no projects and adds one", () => {
		useProjectStore.setState({ projects: [] });
		const change = vi.fn();
		const added = vi.fn();
		const view = render(
			<ProjectSelector selectedProjectId={null} onProjectChange={change} onProjectAdded={added} />,
		);
		expect(screen.getByText("No projects yet")).toBeInTheDocument();
		act(() => pick(selects(view.container)[0], "__add_new__"));
		fireEvent.click(screen.getByText("add the project"));
		expect(change).toHaveBeenCalledWith("new");
		expect(added).toHaveBeenCalledWith({ id: "new" }, true);
	});

	it("adds a project without a callback for it", () => {
		const change = vi.fn();
		const view = render(<ProjectSelector selectedProjectId={null} onProjectChange={change} />);
		act(() => pick(selects(view.container)[0], "__add_new__"));
		fireEvent.click(screen.getByText("add the project"));
		expect(change).toHaveBeenCalledWith("new");
	});
});

describe("shared settings bits", () => {
	it("shows the general error before the environment one, and nothing without either", () => {
		const view = render(<ErrorDisplay error="general" envError="env" />);
		expect(screen.getByRole("alert")).toHaveTextContent("general");
		view.rerender(<ErrorDisplay error={null} envError="env" />);
		expect(screen.getByRole("alert")).toHaveTextContent("env");
		view.rerender(<ErrorDisplay error={null} />);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("asks to pick a project", () => {
		render(<EmptyProjectState />);
		expect(
			screen.getByText("Select a project to view and edit its settings"),
		).toBeInTheDocument();
	});

	it("lists the connectors the main process knows", async () => {
		const spy = vi.spyOn(ProviderService, "getAllProviders").mockResolvedValue([
			{ name: "jira", label: "Jira" },
			{ name: "linear", label: "Linear" },
		] as never);
		expect(await getAllConnectors()).toEqual([
			{ id: "jira", label: "Jira" },
			{ id: "linear", label: "Linear" },
		]);
		spy.mockRestore();
	});
});
