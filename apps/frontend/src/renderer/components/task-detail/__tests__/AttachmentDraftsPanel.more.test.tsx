/** @vitest-environment jsdom */
/**
 * AttachmentDraftsPanel, around the cases next door: ticking everything at
 * once, editing a criterion, accepting requirements only or criteria into a
 * spec, a save that fails, a whiteboard that could not be converted or was
 * converted without a check, an error from the store, and a rule table
 * without a caption, with many rows, without a test, or whose tests changed.
 * The translation echoes each key with its values.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types";

const api = vi.hoisted(() => ({
	fetchDocintelDrafts: vi.fn(),
	extractDocintelDrafts: vi.fn(),
	decideDocintelDrafts: vi.fn(),
	convertWhiteboard: vi.fn(),
	fetchDocintel: vi.fn(),
}));
const persist = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());

vi.mock("../../../lib/agent-tools-api", () => api);
vi.mock("../../../stores/task-store", () => ({ persistUpdateTask: persist }));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}${JSON.stringify(options)}` : key,
		i18n: { language: "en" },
	}),
}));

import { useDocintelDraftsStore } from "../../../stores/docintel-drafts-store";
import { useDocintelStore } from "../../../stores/docintel-store";
import { AttachmentDraftsPanel } from "../AttachmentDraftsPanel";

const task = { id: "t1", specId: "001-orders" } as unknown as Task;

const requirement = {
	key: "req-1",
	id: "FR-001",
	kind: "FR",
	text: "Orders are listed.",
	source: "attachments/spec.pdf",
	page: 1,
	ref: "",
	status: "proposed",
};
const criterion = {
	key: "ac-1",
	text: "A customer sees their orders by date",
	source: "attachments/spec.pdf",
	page: 2,
	status: "proposed",
};

function table(over: Record<string, unknown> = {}, rows: string[][] = [["Gold", "12"]]) {
	return {
		key: "table-1",
		table: { headers: ["Type", "Rebate"], rows, caption: "", source: "aligned", page: 0 },
		source: "attachments/rules.md",
		tests: [
			{ language: "csharp", framework: "xunit", code: "CSHARP", notes: [] },
			{ language: "python", framework: "pytest", code: "PYTHON", notes: [] },
		],
		status: "proposed",
		...over,
	};
}

function payload(drafts: Record<string, unknown> | null, vision?: Record<string, unknown>) {
	return {
		ok: true as const,
		data: {
			drafts: drafts && { requirements: [], criteria: [], tables: [], sources: [], generated_at: "", ...drafts },
			pending: 0,
			readable: [],
			pdfBackends: ["pypdfium2"],
			vision: { images: [], available: false, reason: "no-image", ...vision },
		},
	};
}

function decided(decision: Record<string, unknown>) {
	return { ok: true, data: { ...payload({}).data, decision } };
}

const clipboard = { writeText: vi.fn() };

beforeEach(() => {
	vi.clearAllMocks();
	useDocintelDraftsStore.setState({ byTask: {} });
	useDocintelStore.setState({ byTask: {} });
	api.fetchDocintel.mockResolvedValue({ ok: false, error: "unused" });
	persist.mockResolvedValue(true);
	Object.defineProperty(navigator, "clipboard", { value: clipboard, configurable: true });
});
afterEach(cleanup);

function show(which: Task = task) {
	return render(<AttachmentDraftsPanel task={which} projectPath="/p" />);
}

describe("AttachmentDraftsPanel: deciding", () => {
	it("ticks everything at once, and nothing again", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ requirements: [requirement], criteria: [criterion] }));
		show();
		fireEvent.click(await screen.findByText("tasks:docintel.drafts.selectAll"));
		expect(screen.getByText('tasks:docintel.drafts.accept{"count":2}')).toBeInTheDocument();
		fireEvent.click(screen.getByText("tasks:docintel.drafts.selectNone"));
		expect(screen.getByText('tasks:docintel.drafts.accept{"count":0}')).toBeInTheDocument();
	});

	it("accepts an edited criterion into a task that had none, and says the spec took them", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ criteria: [criterion] }));
		api.decideDocintelDrafts.mockResolvedValue(
			decided({ requirements: [], criteria: ["Sorted by date"], spec_updated: true, description_section: "" }),
		);
		show();
		fireEvent.change(await screen.findByLabelText("tasks:docintel.drafts.editCriterion"), {
			target: { value: "Sorted by date" },
		});
		fireEvent.click(screen.getByLabelText("tasks:docintel.drafts.selectCriterion"));
		fireEvent.click(screen.getByText('tasks:docintel.drafts.accept{"count":1}'));
		await waitFor(() => expect(toast).toHaveBeenCalled());
		expect(api.decideDocintelDrafts.mock.calls[0][1]).toEqual({
			acceptRequirements: {},
			acceptCriteria: { "ac-1": "Sorted by date" },
		});
		expect(persist).toHaveBeenCalledTimes(1);
		expect(persist).toHaveBeenCalledWith("t1", { metadata: { acceptanceCriteria: ["Sorted by date"] } });
		expect(toast).toHaveBeenCalledWith({
			title: "tasks:docintel.drafts.acceptedTitle",
			description: 'tasks:docintel.drafts.acceptedInSpec{"requirements":0,"criteria":1}',
			variant: "default",
		});
	});

	it("adds requirements to an empty description", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ requirements: [requirement] }));
		api.decideDocintelDrafts.mockResolvedValue(
			decided({
				requirements: [{ id: "FR-001", text: "Orders are listed.", key: "req-1" }],
				criteria: [],
				spec_updated: false,
				description_section: "## Requirements",
			}),
		);
		show();
		fireEvent.click(await screen.findByLabelText('tasks:docintel.drafts.select{"id":"FR-001"}'));
		fireEvent.click(screen.getByText('tasks:docintel.drafts.accept{"count":1}'));
		await waitFor(() => expect(persist).toHaveBeenCalledWith("t1", { description: "## Requirements" }));
		expect(persist).toHaveBeenCalledTimes(1);
	});

	it("says the save failed, and does not write the description after a failed criteria save", async () => {
		persist.mockResolvedValue(false);
		api.fetchDocintelDrafts.mockResolvedValue(payload({ criteria: [criterion] }));
		api.decideDocintelDrafts.mockResolvedValue(
			decided({ requirements: [], criteria: [criterion.text], spec_updated: false, description_section: "## R" }),
		);
		show({ ...task, metadata: {} } as unknown as Task);
		fireEvent.click(await screen.findByLabelText("tasks:docintel.drafts.selectCriterion"));
		fireEvent.click(screen.getByText('tasks:docintel.drafts.accept{"count":1}'));
		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith(
				expect.objectContaining({ title: "tasks:docintel.drafts.saveErrorTitle", variant: "destructive" }),
			),
		);
		expect(persist).toHaveBeenCalledTimes(1);
	});

	it("shows what the store could not do", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ criteria: [criterion] }));
		api.decideDocintelDrafts.mockResolvedValue({ ok: false, error: "spec locked" });
		show();
		fireEvent.click(await screen.findByLabelText("tasks:docintel.drafts.selectCriterion"));
		fireEvent.click(screen.getByText('tasks:docintel.drafts.accept{"count":1}'));
		expect(await screen.findByRole("alert")).toHaveTextContent(
			'tasks:docintel.drafts.error{"error":"spec locked"}',
		);
		expect(persist).not.toHaveBeenCalled();
	});
});

describe("AttachmentDraftsPanel: rule tables", () => {
	it("names an untitled table, counts the rows not shown, and copies its test", async () => {
		const rows = Array.from({ length: 10 }, (_, i) => [`T${i}`, String(i)]);
		api.fetchDocintelDrafts.mockResolvedValue(payload({ tables: [table({}, rows)] }));
		clipboard.writeText.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
		show();
		expect(await screen.findByText(/tasks:docintel.rules.untitled/)).toBeInTheDocument();
		expect(screen.getByText("T7")).toBeInTheDocument();
		expect(screen.queryByText("T8")).toBeNull();
		expect(screen.getByText('tasks:docintel.rules.moreRows{"count":2}')).toBeInTheDocument();

		fireEvent.click(screen.getByText("tasks:docintel.rules.copy"));
		expect(await screen.findByText("tasks:docintel.rules.copied")).toBeInTheDocument();
		expect(clipboard.writeText).toHaveBeenCalledWith("CSHARP");

		fireEvent.click(screen.getByText('tasks:docintel.rules.framework{"language":"python","framework":"pytest"}'));
		expect(screen.getByText("tasks:docintel.rules.copy")).toBeInTheDocument();
		fireEvent.click(screen.getByText("tasks:docintel.rules.copy"));
		await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith("PYTHON"));
		expect(screen.getByText("tasks:docintel.rules.copy")).toBeInTheDocument();
	});

	it("says when no language has a test for the table", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ tables: [table({ tests: [] })] }));
		show();
		expect(await screen.findByText("tasks:docintel.rules.noLanguage")).toBeInTheDocument();
		expect(screen.queryByText("tasks:docintel.rules.copy")).toBeNull();
	});

	it("falls back to the first test when the language picked is no longer offered", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(payload({ tables: [table()] }));
		show();
		fireEvent.click(await screen.findByText('tasks:docintel.rules.framework{"language":"python","framework":"pytest"}'));
		expect(screen.getByText("PYTHON")).toBeInTheDocument();
		const entry = useDocintelDraftsStore.getState().byTask.t1;
		const data = entry?.data as ReturnType<typeof payload>["data"];
		act(() =>
			useDocintelDraftsStore.setState({
				byTask: {
					t1: {
						...(entry as NonNullable<typeof entry>),
						data: {
							...data,
							drafts: {
								...(data.drafts as NonNullable<typeof data.drafts>),
								tables: [table({ tests: [{ language: "java", framework: "junit", code: "JAVA", notes: [] }] })],
							},
						} as never,
					},
				},
			}),
		);
		expect(screen.getByText("JAVA")).toBeInTheDocument();
	});
});

describe("AttachmentDraftsPanel: whiteboards", () => {
	it("names the missing vision model by an unknown reason when none is given", async () => {
		api.fetchDocintelDrafts.mockResolvedValue(
			payload(null, { images: ["attachments/board.jpg"], available: false, reason: "" }),
		);
		show();
		expect(await screen.findByText(/tasks:docintel.whiteboard.unavailable/)).toHaveTextContent(
			"tasks:docintel.reason.unknown",
		);
	});

	it.each([
		[
			"why a photo was not converted",
			{ status: "injection", reason: "", path: "", nodes: 0, edges: 0, secrets: [], conformance: null },
			'tasks:docintel.whiteboard.status.injection{"defaultValue":"injection"}',
		],
		[
			"a conversion whose check did not run",
			{
				status: "converted",
				reason: "",
				path: "attachments/board.drawio",
				nodes: 3,
				edges: 1,
				secrets: [],
				conformance: { status: "skipped", findings: 0, inverted: 0 },
			},
			'tasks:docintel.whiteboard.converted{"path":"board.drawio","nodes":3,"edges":1}',
		],
		[
			"a conversion without a check",
			{ status: "converted", reason: "", path: "board.drawio", nodes: 2, edges: 0, secrets: [], conformance: null },
			'tasks:docintel.whiteboard.converted{"path":"board.drawio","nodes":2,"edges":0}',
		],
	])("shows %s", async (_name, result, text) => {
		api.fetchDocintelDrafts.mockResolvedValue(
			payload(null, { images: ["attachments/board.jpg"], available: true, reason: "" }),
		);
		api.convertWhiteboard.mockResolvedValue({ ok: true, data: { result } });
		show();
		fireEvent.click(await screen.findByText("tasks:docintel.whiteboard.convert"));
		expect(await screen.findByText(text)).toBeInTheDocument();
		expect(screen.queryByText(/whiteboard.conformance/)).toBeNull();
		if (result.status !== "converted") expect(api.fetchDocintel).not.toHaveBeenCalled();
	});
});
