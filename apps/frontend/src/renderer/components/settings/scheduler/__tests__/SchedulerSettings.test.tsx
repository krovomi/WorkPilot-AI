/**
 * @vitest-environment jsdom
 *
 * Settings › Planner on a fake Automations API: the scheduler's state and
 * settings, every project's scheduled tasks, the form, the chains and the
 * cron examples.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type {
	AppSettings,
	AutomationRule,
	AutomationsState,
	Project,
	SchedulerStatus,
} from "../../../../../shared/types";
import { useAutomationsStore } from "../../../../stores/automations-store";
import { useProjectStore } from "../../../../stores/project-store";

const confirmAction = vi.hoisted(() => vi.fn());
vi.mock("../../../ui/confirm-dialog", () => ({ confirmAction }));

import { SchedulerSettings } from "../../SchedulerSettings";
import { STATUS_POLL_MS } from "../SchedulerEngine";
import { SCHEDULES_REFRESH_MS } from "../useSchedules";

const project = (id: string, name: string, remote = false) =>
	({ id, name, ...(remote && { remote: {} }) }) as unknown as Project;

const daysRule: AutomationRule = {
	id: "r-days",
	name: "Nightly audit",
	enabled: false,
	trigger: { type: "schedule", time: "22:00", days: [1, 5], title: "Audit", prompt: "Audit deps" },
	draft: true,
	dailyCap: 3,
	createdAt: "2026-12-01T00:00:00.000Z",
};

const cronRule: AutomationRule = {
	id: "r-cron",
	name: "Release train",
	enabled: true,
	trigger: {
		type: "schedule",
		cron: "0 9 * * 1-5",
		title: "Lint",
		prompt: "Run the linters",
		chain: [
			{ title: "Test", prompt: "Run the tests" },
			{ title: "Build", prompt: "Build it" },
		],
	},
	kind: "feature",
	draft: false,
	dailyCap: 1,
	createdAt: "2026-12-01T00:00:00.000Z",
};

const labelRule: AutomationRule = {
	id: "r-label",
	name: "Labelled issues",
	enabled: true,
	trigger: { type: "issue_labeled", label: "bot" },
	draft: true,
	dailyCap: 3,
	createdAt: "2026-12-01T00:00:00.000Z",
};

const localState: AutomationsState = {
	rules: [daysRule, labelRule],
	statuses: { "r-days": { lastRunAt: "2026-12-04T21:00:00.000Z", createdToday: 0, deferred: 0 } },
	activity: [],
};

const serverState: AutomationsState = {
	rules: [cronRule],
	statuses: {
		"r-cron": {
			createdToday: 1,
			deferred: 0,
			lastError: "not_started",
			lastErrorDetail: "window closed",
		},
	},
	nextRuns: { "r-cron": "2026-12-07T08:00:00.000Z" },
	chains: {
		"r-cron": {
			at: "2026-12-05T08:00:00.000Z",
			steps: [
				{ specId: "001-lint", title: "Lint", state: "done" },
				{ specId: "002-test", title: "Test", state: "running" },
				{ specId: "003-build", title: "Build", state: "waiting" },
			],
		},
	},
	activity: [],
	runsOn: "server",
};

const running: SchedulerStatus = {
	running: true,
	checkSeconds: 30,
	lastCheckAt: "2026-12-05T10:00:00.000Z",
	nextCheckAt: "2026-12-05T10:00:30.000Z",
};

const api = {
	get: vi.fn(),
	save: vi.fn(),
	remove: vi.fn(),
	run: vi.fn(),
	onEvent: vi.fn(() => () => undefined),
	schedulerStatus: vi.fn(),
	startScheduler: vi.fn(),
	stopScheduler: vi.fn(),
};
Object.defineProperty(window, "electronAPI", { value: { automations: api }, writable: true });

const states: Record<string, AutomationsState> = {};

function renderPage(settings: Partial<AppSettings> = {}) {
	const change = vi.fn();
	const view = render(
		<SchedulerSettings settings={settings as AppSettings} onSettingsChange={change} />,
	);
	return { change, ...view };
}

beforeEach(() => {
	vi.clearAllMocks();
	states.local = localState;
	states.team = serverState;
	useProjectStore.setState({
		projects: [project("local", "Shop"), project("team", "Team app", true), project("broken", "Old")],
		selectedProjectId: "team",
	});
	useAutomationsStore.setState({ passes: {} });
	api.get.mockImplementation(async (id: string) =>
		states[id] ? { success: true, data: states[id] } : { success: false, error: "no such project" },
	);
	api.save.mockImplementation(async (id: string) => ({ success: true, data: states[id] }));
	api.remove.mockImplementation(async (id: string) => ({ success: true, data: states[id] }));
	api.schedulerStatus.mockResolvedValue({ success: true, data: running });
	api.stopScheduler.mockResolvedValue({ success: true, data: { running: false, checkSeconds: 30 } });
	api.startScheduler.mockResolvedValue({ success: true, data: running });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("the scheduler", () => {
	it("shows its live state and stops and starts it", async () => {
		renderPage();
		expect(await screen.findByText("Running")).toBeInTheDocument();
		expect(screen.getByText(/Last check .* · next check /)).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(await screen.findByText("Stopped")).toBeInTheDocument();
		expect(api.stopScheduler).toHaveBeenCalled();
		expect(screen.getByText(/will not run until the scheduler starts again/)).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Start" }));
		expect(await screen.findByText("Running")).toBeInTheDocument();
		expect(api.startScheduler).toHaveBeenCalled();
	});

	it("says when it has not checked yet, and when its state cannot be read", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.schedulerStatus.mockResolvedValueOnce({ success: true, data: { running: true, checkSeconds: 30 } });
		renderPage();
		expect(await screen.findByText("No check yet")).toBeInTheDocument();

		api.schedulerStatus.mockResolvedValueOnce({ success: false, error: "gone" });
		await act(async () => {
			await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
		});
		expect(await screen.findByText("The scheduler's state could not be read: gone")).toBeInTheDocument();

		api.schedulerStatus.mockResolvedValueOnce({ success: false });
		await act(async () => {
			await vi.advanceTimersByTimeAsync(STATUS_POLL_MS);
		});
		expect(await screen.findByText("The scheduler's state could not be read:")).toBeInTheDocument();
	});

	it("keeps the start switch and the interval in the settings draft", async () => {
		const { change } = renderPage({ schedulerAutoStart: false, schedulerCheckSeconds: 45 });
		await screen.findByText("Running");
		expect(screen.getByText("45 s")).toBeInTheDocument();
		const autoStart = screen.getByRole("switch", { name: "Start the scheduler with the app" });
		expect(autoStart).not.toBeChecked();
		fireEvent.click(autoStart);
		expect(change).toHaveBeenCalledWith(expect.objectContaining({ schedulerAutoStart: true }));
		fireEvent.change(screen.getByRole("slider"), { target: { value: "60" } });
		expect(change).toHaveBeenCalledWith(expect.objectContaining({ schedulerCheckSeconds: 60 }));
	});

	it("shows the defaults when nothing is saved", async () => {
		renderPage();
		await screen.findByText("Running");
		expect(screen.getByText("30 s")).toBeInTheDocument();
		expect(screen.getByRole("switch", { name: "Start the scheduler with the app" })).toBeChecked();
	});
});

describe("the scheduled tasks", () => {
	it("lists every project's scheduled rules with their state, last and next run", async () => {
		renderPage();
		const audit = (await screen.findByText("Nightly audit")).closest("tr") as HTMLElement;
		const table = audit.closest("table") as HTMLElement;
		expect(within(audit).getByText("Shop")).toBeInTheDocument();
		expect(within(audit).getByText(/at 22:00/)).toBeInTheDocument();
		expect(within(audit).getByText("Paused")).toBeInTheDocument();
		expect(within(audit).getByText("Drafts")).toBeInTheDocument();
		expect(within(audit).getByText("No next run")).toBeInTheDocument();
		expect(within(audit).getByText(/^Last /)).toBeInTheDocument();

		const train = within(table).getByText("Release train").closest("tr") as HTMLElement;
		expect(within(train).getByText("Server")).toBeInTheDocument();
		expect(within(train).getByText("0 9 * * 1-5", { selector: "code" })).toBeInTheDocument();
		expect(within(train).getByText(/Chain of 3 cards/)).toBeInTheDocument();
		expect(within(train).getByText(/Starts by itself/)).toBeInTheDocument();
		expect(within(train).getByText("Error")).toBeInTheDocument();
		expect(within(train).getByText(/\(window closed\)/)).toBeInTheDocument();
		expect(within(train).getByText("Never run yet")).toBeInTheDocument();
		expect(within(train).getByText(/^Next /)).toBeInTheDocument();

		expect(within(table).queryByText("Labelled issues")).not.toBeInTheDocument();
		expect(screen.getByText("Old: its scheduled tasks could not be read (no such project).")).toBeInTheDocument();
	});

	it("shows an error without a detail for other reasons", async () => {
		states.team = {
			...serverState,
			statuses: { "r-cron": { createdToday: 0, deferred: 0, lastError: "chain_open", lastErrorDetail: "x" } },
		};
		renderPage();
		const train = (await screen.findByText("Release train", { selector: "td div" })).closest("tr") as HTMLElement;
		expect(within(train).getByText("Error")).toBeInTheDocument();
		expect(within(train).queryByText(/\(x\)/)).not.toBeInTheDocument();
	});

	it("shows a task that has not failed as active", async () => {
		states.team = { ...serverState, statuses: {} };
		renderPage();
		const train = (await screen.findByText("Release train", { selector: "td div" })).closest("tr") as HTMLElement;
		expect(within(train).getByText("Active")).toBeInTheDocument();
	});

	it("pauses a task in its own project", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("switch", { name: /Release train/ }));
		await waitFor(() =>
			expect(api.save).toHaveBeenCalledWith(
				"team",
				expect.objectContaining({ id: "r-cron", enabled: false }),
			),
		);
	});

	it("deletes a task once confirmed", async () => {
		confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		renderPage();
		const button = await screen.findByRole("button", { name: /Delete.*Nightly audit/ });
		fireEvent.click(button);
		await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
		expect(api.remove).not.toHaveBeenCalled();
		fireEvent.click(button);
		await waitFor(() => expect(api.remove).toHaveBeenCalledWith("local", "r-days"));
		expect(confirmAction).toHaveBeenLastCalledWith(
			expect.objectContaining({ title: "Delete « Nightly audit »?", destructive: true }),
		);
	});

	it("shows what the server refused", async () => {
		api.remove.mockResolvedValueOnce({ success: false, error: "Only the owner can delete it" });
		api.remove.mockResolvedValueOnce({ success: false });
		confirmAction.mockResolvedValue(true);
		renderPage();
		fireEvent.click(await screen.findByRole("button", { name: /Delete.*Nightly audit/ }));
		expect(await screen.findByText("Only the owner can delete it")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /Delete.*Nightly audit/ }));
		await waitFor(() => expect(api.remove).toHaveBeenCalledTimes(2));
		expect(await screen.findAllByRole("alert")).not.toHaveLength(0);
	});

	it("reads them again on a timer and after a pass", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		renderPage();
		await screen.findByText("Nightly audit");
		const calls = api.get.mock.calls.length;
		act(() => useAutomationsStore.getState().announce({ projectId: "local", created: 1, reviews: 0 }));
		await waitFor(() => expect(api.get.mock.calls.length).toBeGreaterThan(calls));

		const before = api.get.mock.calls.length;
		await act(async () => {
			await vi.advanceTimersByTimeAsync(SCHEDULES_REFRESH_MS);
		});
		expect(api.get.mock.calls.length).toBeGreaterThan(before);
	});

	it("says when there is none, and when there is no project", async () => {
		states.local = { ...localState, rules: [] };
		states.team = { ...serverState, rules: [] };
		const { unmount } = renderPage();
		expect(await screen.findByText(/No scheduled task yet/)).toBeInTheDocument();
		expect(screen.getByText("No chain has run yet.")).toBeInTheDocument();
		unmount();

		useProjectStore.setState({ projects: [], selectedProjectId: null });
		renderPage();
		expect(screen.getByText(/Add a project first/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add a scheduled task" })).toBeDisabled();
		// An example still opens the form, which cannot be saved without a project.
		fireEvent.click(screen.getByRole("button", { name: "Use 0 22 * * *" }));
		expect(within(screen.getByLabelText("Project")).queryAllByRole("option")).toHaveLength(0);
		expect(screen.getByRole("button", { name: "Save the task" })).toBeDisabled();
	});
});

describe("the form", () => {
	it("edits a cron task with its chain", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("button", { name: /Edit.*Release train/ }));
		expect(screen.getByText("Edit « Release train »")).toBeInTheDocument();
		expect(screen.getByLabelText("Project")).toBeDisabled();
		const cron = screen.getByLabelText("Cron expression");
		expect(cron).toHaveValue("0 9 * * 1-5");
		expect(screen.getByText(/^Next runs: /)).toBeInTheDocument();

		fireEvent.change(cron, { target: { value: "61 * * * *" } });
		expect(screen.getByText(/Not five valid fields/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Save the task" })).toBeDisabled();
		fireEvent.change(cron, { target: { value: "0 0 30 2 *" } });
		expect(screen.getByText(/never fires in the next five years/)).toBeInTheDocument();
		fireEvent.change(cron, { target: { value: " 30 18 * * 5 " } });

		expect(screen.getByText(/each one when the previous card is done/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Move card 3 up" }));
		expect(screen.getByLabelText("Title of card 2")).toHaveValue("Build");
		fireEvent.click(screen.getByRole("button", { name: "Move card 2 down" }));
		expect(screen.getByLabelText("Title of card 2")).toHaveValue("Test");
		fireEvent.click(screen.getByRole("button", { name: "Add a card" }));
		expect(screen.getByRole("button", { name: "Save the task" })).toBeDisabled();
		fireEvent.change(screen.getByLabelText("Title of card 4"), { target: { value: "Deploy" } });
		fireEvent.change(screen.getByLabelText("Description of card 4"), { target: { value: "Ship it" } });
		fireEvent.click(screen.getByRole("button", { name: "Remove card 2" }));

		fireEvent.click(screen.getByRole("button", { name: "Save the task" }));
		await waitFor(() => expect(screen.queryByText("Edit « Release train »")).not.toBeInTheDocument());
		expect(api.save).toHaveBeenCalledWith("team", {
			id: "r-cron",
			name: "Release train",
			enabled: true,
			trigger: {
				type: "schedule",
				cron: "30 18 * * 5",
				title: "Lint",
				prompt: "Run the linters",
				chain: [
					{ title: "Build", prompt: "Build it" },
					{ title: "Deploy", prompt: "Ship it" },
				],
			},
			kind: "feature",
			draft: false,
			dailyCap: 1,
		});
	});

	it("adds a days-and-time task in the open project, and keeps it open on a refusal", async () => {
		api.save.mockResolvedValueOnce({ success: false, error: "A rule needs a name" });
		renderPage();
		await screen.findByText("Nightly audit");
		fireEvent.click(screen.getByRole("button", { name: "Add a scheduled task" }));
		expect(screen.getByText("New scheduled task")).toBeInTheDocument();
		expect(screen.getByLabelText("Project")).toHaveValue("team");
		expect(screen.getByText(/To save, fill in/)).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Project"), { target: { value: "local" } });
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Weekly report" } });
		fireEvent.change(screen.getByLabelText("Card title"), { target: { value: "Report" } });
		fireEvent.change(screen.getByLabelText("What the agent has to do"), { target: { value: "Write it" } });

		// Days and a time become the same cron, and back.
		fireEvent.click(screen.getByRole("button", { name: "Cron expression" }));
		expect(screen.getByLabelText("Cron expression")).toHaveValue("0 9 * * 1,2,3,4,5");
		fireEvent.click(screen.getByRole("button", { name: "Cron expression" }));
		fireEvent.click(screen.getByRole("button", { name: "Days and time" }));
		const days = screen.getByRole("group", { name: "Days" });
		for (const day of within(days).getAllByRole("button")) {
			if (day.getAttribute("aria-pressed") === "true") fireEvent.click(day);
		}
		expect(screen.getByRole("button", { name: "Save the task" })).toBeDisabled();
		fireEvent.click(within(days).getAllByRole("button")[0]);
		fireEvent.change(screen.getByLabelText("Card kind"), { target: { value: "bug_fix" } });
		fireEvent.change(screen.getByLabelText("Cards per day, at most"), { target: { value: "x" } });
		const draft = screen.getByRole("switch", { name: "Draft cards" });
		fireEvent.click(draft);
		expect(screen.getByText(/start/i, { selector: "p.text-warning" })).toBeInTheDocument();
		fireEvent.click(draft);

		fireEvent.click(screen.getByRole("button", { name: "Save the task" }));
		expect(await screen.findByText("A rule needs a name")).toBeInTheDocument();
		expect(api.save).toHaveBeenCalledWith("local", {
			name: "Weekly report",
			enabled: true,
			trigger: { type: "schedule", time: "09:00", days: [1], title: "Report", prompt: "Write it" },
			kind: "bug_fix",
			draft: true,
			dailyCap: 1,
		});
		expect(screen.getByText("New scheduled task")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByText("New scheduled task")).not.toBeInTheDocument();
	});

	it("edits a days-and-time task in its days and time", async () => {
		renderPage();
		fireEvent.click(await screen.findByRole("button", { name: /Edit.*Nightly audit/ }));
		expect(screen.getByRole("button", { name: "Days and time" })).toHaveAttribute("aria-pressed", "true");
		// Choosing the mode already on changes nothing.
		fireEvent.click(screen.getByRole("button", { name: "Days and time" }));
		const time = screen.getByLabelText("Time");
		fireEvent.change(time, { target: { value: "07:15" } });
		fireEvent.blur(time);
		fireEvent.click(screen.getByRole("button", { name: "Save the task" }));
		await waitFor(() =>
			expect(api.save).toHaveBeenCalledWith(
				"local",
				expect.objectContaining({
					id: "r-days",
					trigger: { type: "schedule", time: "07:15", days: [1, 5], title: "Audit", prompt: "Audit deps" },
				}),
			),
		);
	});

	it("caps the chain at nine following cards", async () => {
		renderPage();
		await screen.findByText("Nightly audit");
		fireEvent.click(screen.getByRole("button", { name: "Add a scheduled task" }));
		const add = screen.getByRole("button", { name: "Add a card" });
		for (let i = 0; i < 9; i++) fireEvent.click(add);
		expect(add).toBeDisabled();
		expect(screen.getByText("At most 9 cards follow the first one.")).toBeInTheDocument();
		expect(screen.getByText(/every card of the chain waits for you/)).toBeInTheDocument();
	});

	it("puts a cron example in a new form, or in the open one", async () => {
		renderPage();
		await screen.findByText("Nightly audit");
		fireEvent.click(screen.getByRole("button", { name: "Use */15 * * * *" }));
		expect(screen.getByText("New scheduled task")).toBeInTheDocument();
		expect(screen.getByLabelText("Cron expression")).toHaveValue("*/15 * * * *");
		fireEvent.click(screen.getByRole("button", { name: "Use 0 3 * * 1" }));
		expect(screen.getByLabelText("Cron expression")).toHaveValue("0 3 * * 1");
	});

	it("opens a new task in the first project when the open one is not listed", async () => {
		useProjectStore.setState({ selectedProjectId: "elsewhere" });
		renderPage();
		await screen.findByText("Nightly audit");
		fireEvent.click(screen.getByRole("button", { name: "Add a scheduled task" }));
		expect(screen.getByLabelText("Project")).toHaveValue("local");
	});
});

describe("the chains", () => {
	it("shows the latest run of each chain, card by card", async () => {
		renderPage();
		const section = (await screen.findByRole("heading", { name: "Chains in progress" })).closest(
			"section",
		) as HTMLElement;
		await within(section).findByText("Release train");
		expect(within(section).getByText(/Team app · created /)).toBeInTheDocument();
		expect(within(section).getByText("Done")).toBeInTheDocument();
		expect(within(section).getByText("In progress")).toBeInTheDocument();
		expect(within(section).getByText("Waiting")).toBeInTheDocument();
		expect(within(section).getByText("Lint", { exact: false }).className).toContain("line-through");
	});
});
