/**
 * Automations, rule by rule: each trigger read back into the form and sent
 * again, the schedule's days, the card settings, the list's switches, Run now,
 * and the statuses and activity lines.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomationRule, AutomationsState } from "../../../../../shared/types";
import { AutomationsIntegration } from "../AutomationsIntegration";

vi.mock("../../../task-engine/EngineTrioPicker", () => ({
	EngineTrioPicker: ({ value, onChange }: { value: { provider: string }; onChange: (v: unknown) => void }) => (
		<button type="button" onClick={() => onChange({ ...value, provider: "ollama" })}>
			engine {value.provider}
		</button>
	),
}));
vi.mock("../../../../hooks/useConfiguredProviders", () => ({
	useConfiguredProviders: () => ({ providers: [], loading: false }),
}));
const loadTasks = vi.hoisted(() => vi.fn());
vi.mock("../../../../stores/task-store", () => ({ loadTasks }));

const api = { get: vi.fn(), save: vi.fn(), remove: vi.fn(), run: vi.fn() };
const base = { enabled: true, draft: true, dailyCap: 3, createdAt: "2026-10-20T00:00:00.000Z" };
const rules: Record<string, AutomationRule> = {
	ci: { ...base, id: "r-ci", name: "Red CI", trigger: { type: "ci_failed" }, kind: "bug_fix" },
	ciBranch: { ...base, id: "r-cib", name: "Red develop", trigger: { type: "ci_failed", branch: "develop" } },
	pr: { ...base, id: "r-pr", name: "PRs", trigger: { type: "pr_opened", base: "main" } },
	schedule: {
		...base,
		id: "r-sch",
		name: "Daily",
		draft: false,
		trigger: { type: "schedule", time: "08:30", days: [1, 3], title: "Stand-up", prompt: "Sum up" },
		engine: { provider: "anthropic", model: "m", reasoning: "medium" } as never,
	},
	sentry: {
		...base,
		id: "r-sen",
		name: "Sentry",
		trigger: { type: "prod_incident", org: "acme", project: "web", host: "sentry.example.com" },
	},
	issue: { ...base, id: "r-iss", name: "Bugs", trigger: { type: "issue_labeled", label: "bug" } },
	anyPr: { ...base, id: "r-any", name: "Any PR", trigger: { type: "pr_opened" } },
	inbox: { ...base, id: "r-inb", name: "Inbox", enabled: false, trigger: { type: "prod_incident" } },
};
const state = (over: Partial<AutomationsState> = {}): AutomationsState => ({
	rules: Object.values(rules),
	statuses: {},
	activity: [],
	...over,
});
const ok = (data: AutomationsState) => ({ success: true, data });

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	loadTasks.mockReset();
	api.get.mockResolvedValue(ok(state()));
	api.save.mockResolvedValue(ok(state()));
	api.remove.mockResolvedValue(ok(state({ rules: [] })));
	api.run.mockResolvedValue(ok(state()));
	Object.assign(window.electronAPI, { automations: api });
});

const show = async () => {
	render(<AutomationsIntegration projectId="p1" />);
	await screen.findByText("Red CI");
};
const edit = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));
const saveRule = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Save rule" })));
const sent = () => api.save.mock.lastCall?.[1];

describe("AutomationsIntegration — the list", () => {
	it("sums up each trigger and what its cards do", async () => {
		await show();
		expect(screen.getByText(/CI red on the project's main branch · cards wait for you/)).toBeInTheDocument();
		expect(screen.getByText(/CI red on develop/)).toBeInTheDocument();
		expect(screen.getByText(/PR opened into main · reviews wait for you/)).toBeInTheDocument();
		expect(screen.getByText(/Mon, Wed at 08:30 · cards start at once/)).toBeInTheDocument();
		expect(screen.getByText(/Production incident from Sentry acme\/web and the inbox/)).toBeInTheDocument();
		expect(screen.getByText(/^Production incident from the inbox/)).toBeInTheDocument();
		expect(screen.getAllByText(/Not run yet · 0 cards today \(at most 3\)/).length).toBeGreaterThan(0);
	});

	it("turns a rule on or off, deletes it, and says when a call fails without a reason", async () => {
		await show();
		await act(async () => fireEvent.click(screen.getByRole("switch", { name: "Turn Inbox on or off" })));
		expect(sent()).toMatchObject({ id: "r-inb", enabled: true, trigger: { type: "prod_incident", org: "" } });

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete Red CI" })));
		expect(api.remove).toHaveBeenCalledWith("p1", "r-ci");
		expect(await screen.findByText("No rule yet.")).toBeInTheDocument();

		api.save.mockResolvedValue({ success: false });
		fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
		await saveRule();
		expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong");
	});

	it("runs the rules now and reloads the board, or keeps the board when it fails", async () => {
		await show();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Run now/ })));
		expect(api.run).toHaveBeenCalledWith("p1");
		expect(loadTasks).toHaveBeenCalledWith("p1", { forceRefresh: true });

		loadTasks.mockReset();
		api.run.mockResolvedValue({ success: false, error: "Offline" });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Run now/ })));
		expect(loadTasks).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("Offline");
	});

	it("cannot run when every rule is off", async () => {
		api.get.mockResolvedValue(ok(state({ rules: [rules.inbox] })));
		render(<AutomationsIntegration projectId="p1" />);
		await screen.findByText("Inbox");
		expect(screen.getByRole("button", { name: /Run now/ })).toBeDisabled();
	});

	it("shows the last pass, a raw failure detail and the activity reasons", async () => {
		api.get.mockResolvedValue(
			ok(
				state({
					rules: [rules.ci],
					statuses: {
						"r-ci": {
							lastRunAt: "2026-10-26T09:00:00.000Z",
							createdToday: 1,
							deferred: 0,
							lastError: "card_failed",
							lastErrorDetail: "disk full",
						},
					},
					activity: [
						{
							at: "2026-10-26T09:00:00.000Z",
							ruleId: "r-ci",
							ruleName: "Red CI",
							outcome: "failed",
							subject: "run 12",
							reason: "card_failed",
							detail: "disk full",
						},
						{ at: "2026-10-26T09:01:00.000Z", ruleId: "r-ci", ruleName: "Red CI", outcome: "created", subject: "run 13", specId: "042" },
					],
				}),
			),
		);
		render(<AutomationsIntegration projectId="p1" />);
		expect(await screen.findByText(/Last pass/)).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("disk full");
		// Once on the rule, once on the activity line
		expect(screen.getAllByText(/\(disk full\)/)).toHaveLength(2);
	});
});

describe("AutomationsIntegration — editing", () => {
	it("reads a CI rule back, keeps its trigger, and sends it with its branch and kind", async () => {
		await show();
		edit("Red develop");
		expect(screen.getByLabelText("When")).toBeDisabled();
		expect(screen.getByLabelText("Branch")).toHaveValue("develop");
		fireEvent.change(screen.getByLabelText("Branch"), { target: { value: "main" } });
		fireEvent.change(screen.getByLabelText("Card kind"), { target: { value: "refactoring" } });
		await saveRule();
		expect(sent()).toEqual({
			id: "r-cib",
			name: "Red develop",
			enabled: true,
			trigger: { type: "ci_failed", branch: "main" },
			kind: "refactoring",
			draft: true,
			dailyCap: 3,
		});
		expect(screen.queryByRole("button", { name: "Save rule" })).not.toBeInTheDocument();
	});

	it("reads a CI rule without a branch, and a PR rule with its base", async () => {
		await show();
		edit("Red CI");
		expect(screen.getByLabelText("Branch")).toHaveValue("");
		expect(screen.getByLabelText("Card kind")).toHaveValue("bug_fix");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		edit("PRs");
		expect(screen.getByLabelText("Base branch")).toHaveValue("main");
		await saveRule();
		expect(sent()).toMatchObject({ trigger: { type: "pr_opened", base: "main" } });
	});

	it("reads a schedule back with its days, title, prompt and engine", async () => {
		await show();
		edit("Daily");
		expect(screen.getByLabelText("Card title")).toHaveValue("Stand-up");
		expect(screen.getByRole("button", { name: "Mon" })).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByRole("button", { name: "Tue" })).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(screen.getByRole("button", { name: "Mon" }));
		fireEvent.click(screen.getByRole("button", { name: "Fri" }));
		fireEvent.change(screen.getByLabelText("Card title"), { target: { value: "Retro" } });
		fireEvent.change(screen.getByLabelText("Card description"), { target: { value: "What went well" } });
		fireEvent.click(screen.getByRole("button", { name: "engine anthropic" }));
		fireEvent.change(screen.getByLabelText("Cards per day, at most"), { target: { value: "" } });
		await saveRule();
		expect(sent()).toMatchObject({
			trigger: { type: "schedule", time: "08:30", days: [3, 5], title: "Retro", prompt: "What went well" },
			engine: { provider: "ollama" },
			draft: false,
			dailyCap: 1,
		});
	});

	it("reads a Sentry rule back and sends its fields trimmed", async () => {
		await show();
		edit("Sentry");
		expect(screen.getByLabelText("Sentry host")).toHaveValue("sentry.example.com");
		fireEvent.change(screen.getByLabelText("Sentry organisation"), { target: { value: " acme2 " } });
		fireEvent.change(screen.getByLabelText("Sentry project"), { target: { value: " api " } });
		fireEvent.change(screen.getByLabelText("Sentry host"), { target: { value: " " } });
		await saveRule();
		expect(sent()).toMatchObject({ trigger: { type: "prod_incident", org: "acme2", project: "api", host: "" } });
	});

	it("reads an issue rule's label and a PR rule without a base", async () => {
		await show();
		edit("Bugs");
		expect(screen.getByLabelText("Label")).toHaveValue("bug");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		edit("Any PR");
		expect(screen.getByLabelText("Base branch")).toHaveValue("");
	});

	it("an inbox-only rule reads back with empty Sentry fields", async () => {
		await show();
		edit("Inbox");
		expect(screen.getByLabelText("Sentry organisation")).toHaveValue("");
		expect(screen.getByLabelText("Sentry project")).toHaveValue("");
	});

	it("a new incident rule is a bug fix unless a kind was chosen, and the engine can be picked or left", async () => {
		await show();
		fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
		fireEvent.change(screen.getByLabelText("When"), { target: { value: "prod_incident" } });
		expect(screen.getByLabelText("Card kind")).toHaveValue("bug_fix");
		fireEvent.change(screen.getByLabelText("Card kind"), { target: { value: "feature" } });
		fireEvent.change(screen.getByLabelText("When"), { target: { value: "ci_failed" } });
		expect(screen.getByLabelText("Card kind")).toHaveValue("feature");

		fireEvent.click(screen.getByRole("switch", { name: "Choose the engine" }));
		expect(screen.getByRole("button", { name: /^engine / })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("switch", { name: "Choose the engine" }));
		expect(screen.queryByRole("button", { name: /^engine / })).not.toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Cards per day, at most"), { target: { value: "5" } });
		await saveRule();
		await waitFor(() => expect(sent()).toMatchObject({ kind: "feature", dailyCap: 5 }));
		expect(sent()).not.toHaveProperty("engine");
	});

	it("edits a new scheduled rule's time and the label of an issue rule", async () => {
		await show();
		fireEvent.click(screen.getByRole("button", { name: "Add a rule" }));
		fireEvent.change(screen.getByLabelText("Label"), { target: { value: "bug" } });
		fireEvent.change(screen.getByLabelText("When"), { target: { value: "schedule" } });
		const time = screen.getByLabelText("Time");
		fireEvent.focus(time);
		fireEvent.change(time, { target: { value: "18:15" } });
		fireEvent.blur(time);
		await saveRule();
		expect(sent()).toMatchObject({ trigger: { type: "schedule", time: "18:15", days: [1, 2, 3, 4, 5] } });
	});
});
