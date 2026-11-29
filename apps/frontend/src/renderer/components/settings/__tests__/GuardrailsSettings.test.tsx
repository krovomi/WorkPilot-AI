/**
 * The guardrails editor, in the toolbox and in the Settings dialog: the rules
 * loaded for the project, every field written back to the store, adding,
 * deleting and saving, the tester, and a server project left to the server.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { GuardrailRuleDoc } from "../../../../preload/api/modules/guardrails-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGuardrailsStore } from "../../../stores/guardrails-store";
import { useProjectStore } from "../../../stores/project-store";
import { GuardrailsSettings, GuardrailsView } from "../GuardrailsSettings";

vi.mock("../GovernancePolicyPanel", () => ({ GovernancePolicyPanel: () => null }));
vi.mock("../GuardrailsActivity", () => ({ GuardrailsActivity: () => null }));
vi.mock("../ServerGovernancePanel", () => ({
	ServerGovernancePanel: ({ projectId }: { projectId: string }) => <p>server rules of {projectId}</p>,
}));

const api = {
	loadGuardrails: vi.fn(),
	saveGuardrails: vi.fn(),
	testGuardrails: vi.fn(),
	validateGuardrails: vi.fn(),
	getGuardrailActivity: vi.fn(),
};
const rule = (over: Partial<GuardrailRuleDoc> = {}): GuardrailRuleDoc => ({
	id: "no-force",
	description: "No force push",
	action: "deny",
	when: { tool: "Bash", command_pattern: "--force", branch: "main" },
	...over,
});
const useProject = (project: { id: string; path: string; remote?: boolean } | undefined) =>
	useProjectStore.setState({ getActiveProject: () => project } as never);

let initialGuardrails: ReturnType<typeof useGuardrailsStore.getState>;
let initialProjects: ReturnType<typeof useProjectStore.getState>;
beforeEach(() => {
	initialGuardrails = useGuardrailsStore.getState();
	initialProjects = useProjectStore.getState();
	for (const fn of Object.values(api)) fn.mockReset();
	api.loadGuardrails.mockResolvedValue({ version: 1, rules: [rule()] });
	api.saveGuardrails.mockResolvedValue(true);
	api.validateGuardrails.mockResolvedValue(null);
	api.getGuardrailActivity.mockResolvedValue(null);
	Object.assign(window.electronAPI, api);
	useProject({ id: "p1", path: "/work/p1" });
});
afterEach(() => {
	useGuardrailsStore.setState(initialGuardrails, true);
	useProjectStore.setState(initialProjects, true);
});

// The rules and the tester share labels ("Tool(s)", "Bash command pattern")
const area = (title: string) => within(screen.getByText(title).closest("section") as HTMLElement);
const rulesArea = () => area("Rules agents respect");
const testerArea = () => area("Test a tool call");
const change = (label: string, value: string) =>
	fireEvent.change(rulesArea().getByLabelText(label), { target: { value } });
const showView = () => act(async () => void render(<GuardrailsView />));
const rules = () => useGuardrailsStore.getState().doc.rules;

describe("GuardrailsView", () => {
	it("asks for a project when none is open", async () => {
		useProject(undefined);
		await showView();
		expect(screen.getByText("Select a project to manage its guardrails.")).toBeInTheDocument();
		expect(api.loadGuardrails).not.toHaveBeenCalled();
	});

	it("leaves a server project's rules to the server", async () => {
		useProject({ id: "srv", path: "/mirror", remote: true });
		await showView();
		expect(screen.getByText("server rules of srv")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Add rule/ })).not.toBeInTheDocument();
		expect(api.loadGuardrails).not.toHaveBeenCalled();
	});

	it("loads the project's rules and shows each field", async () => {
		await showView();
		expect(api.loadGuardrails).toHaveBeenCalledWith("/work/p1");
		expect(screen.getByText("1 active rule")).toBeInTheDocument();
		expect(screen.getByLabelText("rule id")).toHaveValue("no-force");
		expect(rulesArea().getByLabelText("Tool(s)")).toHaveValue("Bash");
		expect(rulesArea().getByLabelText("Branch(es)")).toHaveValue("main");
		expect(screen.getByRole("button", { name: "Deny" })).toHaveAttribute("aria-pressed", "true");
	});

	it("writes every field back to the rule", async () => {
		await showView();
		change("rule id", "no-sql");
		change("What does this rule enforce?", "Keep SQL reviewed");
		fireEvent.click(screen.getByRole("button", { name: "Require approval" }));
		change("Tool(s)", "Write, , Edit ");
		change("Path prefix", "migrations/");
		change("Path regex", "\\.sql$");
		change("Content regex", "DROP");
		change("Bash command pattern", "");
		change("Path glob", "**/*.sql");
		change("Pattern the change adds", "TODO");
		change("Max content lines", "200");
		change("New file: max lines", "300");
		change("Branch(es)", "main, release/*");
		fireEvent.click(screen.getByRole("button", { name: "Removes a test" }));
		fireEvent.click(screen.getByRole("button", { name: "Adds a dependency" }));
		change("Message to the agent (what to do instead)", "Ask a reviewer");
		expect(rules()[0]).toEqual({
			id: "no-sql",
			description: "Keep SQL reviewed",
			action: "require_approval",
			message: "Ask a reviewer",
			when: {
				tool: ["Write", "Edit"],
				path_prefix: "migrations/",
				path_regex: "\\.sql$",
				content_regex: "DROP",
				command_pattern: undefined,
				path_glob: "**/*.sql",
				adds_regex: "TODO",
				content_max_lines: 200,
				new_file_max_lines: 300,
				branch: ["main", "release/*"],
				deletes_tests: true,
				adds_dependency: true,
			},
		});
	});

	it("clears the optional fields and switches the flags off again", async () => {
		api.loadGuardrails.mockResolvedValue({
			version: 1,
			rules: [
				rule({
					message: "Stop",
					when: { content_max_lines: 9, new_file_max_lines: 9, branch: ["a"], deletes_tests: true, adds_dependency: true },
				}),
			],
		});
		await showView();
		change("Max content lines", "");
		change("New file: max lines", "");
		change("Branch(es)", " , ");
		change("Message to the agent (what to do instead)", "");
		fireEvent.click(screen.getByRole("button", { name: "Removes a test" }));
		fireEvent.click(screen.getByRole("button", { name: "Adds a dependency" }));
		expect(rules()[0].message).toBeUndefined();
		expect(rules()[0].when).toEqual({
			content_max_lines: undefined,
			new_file_max_lines: undefined,
			branch: undefined,
			deletes_tests: undefined,
			adds_dependency: undefined,
		});
		expect(rulesArea().getByLabelText("Tool(s)")).toHaveValue("");
	});

	it("adds a rule, deletes one without moving the others' fields, and saves", async () => {
		await showView();
		const save = screen.getByRole("button", { name: "Save" });
		expect(save).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: /Add rule/ }));
		expect(screen.getByText("2 active rules")).toBeInTheDocument();
		fireEvent.change(screen.getAllByLabelText("rule id")[1], { target: { value: "second" } });

		fireEvent.click(screen.getAllByRole("button", { name: "Delete the rule" })[0]);
		expect(rules().map((r) => r.id)).toEqual(["second"]);
		expect(screen.getAllByLabelText("rule id")).toHaveLength(1);
		expect(screen.getByLabelText("rule id")).toHaveValue("second");
		expect(rulesArea().getByLabelText("Tool(s)")).toHaveValue("Write, Edit");

		await act(async () => fireEvent.click(save));
		expect(api.saveGuardrails).toHaveBeenCalledWith("/work/p1", { version: 1, rules: rules() });
	});

	it("offers to add the first rule, and shows an unknown action in a neutral tone", async () => {
		api.loadGuardrails.mockResolvedValue({ version: 1, rules: [] });
		await showView();
		expect(screen.getByText("No rule yet")).toBeInTheDocument();
		const addButtons = screen.getAllByRole("button", { name: /Add rule/ });
		act(() => useGuardrailsStore.setState({ doc: { version: 1, rules: [rule({ action: "audit" as never })] } }));
		expect(screen.getByLabelText("rule id")).toHaveValue("no-force");
		expect(screen.queryByRole("button", { name: "Deny", pressed: true })).not.toBeInTheDocument();
		act(() => useGuardrailsStore.setState({ doc: { version: 1, rules: [] } }));
		fireEvent.click(screen.getAllByRole("button", { name: /Add rule/ })[addButtons.length - 1]);
		expect(rules()).toHaveLength(1);
	});

	it("says when the rules could not be read", async () => {
		api.loadGuardrails.mockRejectedValue(new Error("unreadable"));
		await showView();
		expect(screen.getByRole("alert")).toHaveTextContent("unreadable");
	});
});

describe("Guardrails tester", () => {
	it("tests a file write, then a command, shows the verdict and clears it", async () => {
		api.testGuardrails.mockResolvedValue({ action: "deny", triggered: ["no-force"], message: "Force push refused" });
		await showView();
		fireEvent.change(screen.getByLabelText("File path"), { target: { value: "migrations/1.sql" } });
		fireEvent.change(screen.getByLabelText("file content…"), { target: { value: "DROP TABLE x;" } });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Run test/ })));
		expect(api.testGuardrails).toHaveBeenCalledWith("/work/p1", "Write", {
			file_path: "migrations/1.sql",
			content: "DROP TABLE x;",
		});

		fireEvent.click(testerArea().getByRole("tab", { name: "Bash" }));
		fireEvent.change(testerArea().getByRole("textbox", { name: "Bash command pattern" }), {
			target: { value: "git push --force" },
		});
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Run test/ })));
		expect(api.testGuardrails).toHaveBeenLastCalledWith("/work/p1", "Bash", { command: "git push --force" });
		const verdict = screen.getByRole("status");
		expect(verdict).toHaveTextContent("Deny");
		expect(verdict).toHaveTextContent("no-force");
		expect(verdict).toHaveTextContent("Force push refused");

		fireEvent.click(screen.getByRole("button", { name: "Clear the result" }));
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
	});

	it("shows an allowed call without naming any rule", async () => {
		api.testGuardrails.mockResolvedValue({ action: "allow", triggered: [], message: "No rule matched" });
		await showView();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Run test/ })));
		expect(screen.getByRole("status")).toHaveTextContent("Allow");
		expect(screen.getByRole("status")).toHaveTextContent("No rule matched");
	});
});

describe("GuardrailsSettings", () => {
	it("edits and saves the rules inside the Settings dialog", async () => {
		await act(async () => void render(<GuardrailsSettings />));
		fireEvent.click(screen.getByRole("button", { name: /Add rule/ }));
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
		expect(api.saveGuardrails).toHaveBeenCalledWith("/work/p1", expect.objectContaining({ rules: rules() }));
	});

	it("asks for a project, or points a server project to the server", async () => {
		useProject(undefined);
		const view = render(<GuardrailsSettings />);
		expect(screen.getByText("Select a project to manage its guardrails.")).toBeInTheDocument();
		view.unmount();
		useProject({ id: "srv", path: "/mirror", remote: true });
		render(<GuardrailsSettings />);
		expect(screen.getByText("server rules of srv")).toBeInTheDocument();
	});
});
