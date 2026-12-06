/**
 * @vitest-environment jsdom
 */
/**
 * The readable forms of a working document: the plan, the request, a
 * Markdown note, any JSON; and the raw text when asked or when the file
 * does not parse.
 */
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { describe, expect, it } from "vitest";
import "../../../../shared/i18n";
import { hasReadableView, WorkingDocView } from "../WorkingDocView";
import { describeWorkingDoc } from "../working-docs-model";

const SPECS = "/repo/.workpilot/specs/001-test";

function doc(relPath: string) {
	return describeWorkingDoc({ path: `${SPECS}/${relPath}`, relPath });
}

const PLAN = JSON.stringify({
	feature: "Export CSV",
	phases: [
		{
			name: "Build the export",
			subtasks: [
				{
					id: "1.1",
					description: "Create the use case",
					status: "completed",
					files_changed: ["src/Export.cs"],
				},
				{ id: "1.2", description: "", status: "in_progress" },
			],
		},
		{
			subtasks: [
				{ id: "2.1", description: "Test", status: "failed" },
				{ id: "2.2", description: "Wait", status: "blocked" },
				{ id: "2.3", description: "Docs", status: "pending" },
			],
		},
		{ name: "Later", subtasks: [] },
	],
	final_acceptance: ["The CSV opens in Excel"],
});

describe("WorkingDocView: the plan", () => {
	it("shows phases of steps with their state, files and completion criteria", () => {
		render(
			<WorkingDocView doc={doc("implementation_plan.json")} content={PLAN} mode="readable" />,
		);
		expect(screen.getByText("Export CSV")).toBeInTheDocument();
		expect(screen.getByText("3 phases · 5 subtasks")).toBeInTheDocument();
		expect(screen.getByText("Phase 1 · Build the export")).toBeInTheDocument();
		// A phase without a name keeps its number.
		expect(screen.getByText("Phase 2")).toBeInTheDocument();
		expect(screen.getByText("No subtask in this phase")).toBeInTheDocument();
		expect(screen.getByText("Create the use case")).toBeInTheDocument();
		// A step without a description shows its id.
		expect(screen.getByText("1.2")).toBeInTheDocument();
		expect(screen.getByText("src/Export.cs")).toBeInTheDocument();
		for (const state of ["Done", "In progress", "Failed", "Blocked", "To do"]) {
			expect(screen.getByTitle(state)).toBeInTheDocument();
		}
		expect(screen.getByText("Completion criteria")).toBeInTheDocument();
		expect(screen.getByText("The CSV opens in Excel")).toBeInTheDocument();
	});

	it("says when the planner has not written the plan yet", () => {
		render(
			<WorkingDocView
				doc={doc("implementation_plan.json")}
				content='{"phases":[]}'
				mode="readable"
			/>,
		);
		expect(screen.getByText("0 phases · 0 subtasks")).toBeInTheDocument();
		expect(
			screen.getByText("The plan has no phase yet: the planner has not written it."),
		).toBeInTheDocument();
		expect(screen.queryByText("Completion criteria")).not.toBeInTheDocument();
	});
});

describe("WorkingDocView: the request", () => {
	it("shows the description as Markdown, the criteria, the context and the rest", () => {
		render(
			<WorkingDocView
				doc={doc("requirements.json")}
				content={JSON.stringify({
					task_description: "Add an **export**",
					workflow_type: "feature",
					acceptance_criteria: ["CSV has a header"],
					additional_context: "Clean architecture",
					attached_images: [{ filename: "mock.png" }],
					jira_key: "PRJ-12",
				})}
				mode="readable"
			/>,
		);
		expect(screen.getByText("Task type: feature")).toBeInTheDocument();
		expect(screen.getByText("export").tagName).toBe("STRONG");
		expect(screen.getByText("CSV has a header")).toBeInTheDocument();
		expect(screen.getByText("Clean architecture")).toBeInTheDocument();
		expect(screen.getByText("mock.png")).toBeInTheDocument();
		expect(screen.getByText("Other information")).toBeInTheDocument();
		expect(screen.getByText("jira_key")).toBeInTheDocument();
		expect(screen.getByText("PRJ-12")).toBeInTheDocument();
	});

	it("says when the request has no description, and shows only what it has", () => {
		render(
			<WorkingDocView doc={doc("requirements.json")} content="{}" mode="readable" />,
		);
		expect(screen.getByText("The request has no description")).toBeInTheDocument();
		expect(screen.queryByText(/Task type/)).not.toBeInTheDocument();
		expect(screen.queryByText("Acceptance criteria")).not.toBeInTheDocument();
		expect(screen.queryByText("Additional context")).not.toBeInTheDocument();
		expect(screen.queryByText("Attachments")).not.toBeInTheDocument();
		expect(screen.queryByText("Other information")).not.toBeInTheDocument();
	});
});

describe("WorkingDocView: Markdown", () => {
	it("renders a note, links as text and images as their text only", () => {
		const { container } = render(
			<WorkingDocView
				doc={doc("CLAUDE_NOTES.md")}
				content={
					"# Notes\n\nSee [the docs](https://example.com) ![a diagram](https://example.com/x.png)\n\n<script>alert(1)</script>\n\n| a | b |\n|---|---|\n| 1 | 2 |"
				}
				mode="readable"
			/>,
		);
		expect(screen.getByRole("heading", { name: "Notes" })).toBeInTheDocument();
		expect(screen.getByText("the docs").tagName).toBe("SPAN");
		expect(container.querySelector("a")).toBeNull();
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(screen.getByText("a diagram")).toBeInTheDocument();
		expect(screen.getByRole("table")).toBeInTheDocument();
	});

	it("shows an image without alt text as nothing", () => {
		const { container } = render(
			<WorkingDocView doc={doc("n.md")} content="![](x.png)" mode="readable" />,
		);
		expect(container.querySelector("img")).toBeNull();
	});
});

describe("WorkingDocView: any JSON", () => {
	it("shows labelled values, lists, empty values and deep values as JSON", () => {
		render(
			<WorkingDocView
				doc={doc("complexity_assessment.json")}
				content={JSON.stringify({
					complexity: "standard",
					score: 3,
					flags: ["qa", "docs"],
					none: null,
					empty: [],
					blank: {},
					deep: { a: { b: { c: { d: 1 } } } },
					list: [{ name: "x" }],
				})}
				mode="readable"
			/>,
		);
		expect(screen.getByText("complexity")).toBeInTheDocument();
		expect(screen.getByText("standard")).toBeInTheDocument();
		expect(screen.getByText("3")).toBeInTheDocument();
		expect(screen.getByText("qa")).toBeInTheDocument();
		expect(screen.getAllByText("—")).toHaveLength(3);
		expect(screen.getByText('{"d":1}')).toBeInTheDocument();
		expect(screen.getByText("x")).toBeInTheDocument();
	});

	it("shows a top-level array or value as it is", () => {
		const { rerender } = render(
			<WorkingDocView doc={doc("list.json")} content="[1, 2]" mode="readable" />,
		);
		expect(screen.getByRole("list")).toBeInTheDocument();
		rerender(<WorkingDocView doc={doc("v.json")} content="true" mode="readable" />);
		expect(screen.getByText("true")).toBeInTheDocument();
	});
});

describe("WorkingDocView: raw", () => {
	it("shows the JSON formatted when asked for the raw text", () => {
		const { container } = render(
			<WorkingDocView doc={doc("implementation_plan.json")} content='{"a":1}' mode="raw" />,
		);
		expect(container.querySelector("pre")?.textContent).toBe('{\n  "a": 1\n}');
	});

	it("falls back to the raw text when the readable form cannot be built", () => {
		const { container, rerender } = render(
			<WorkingDocView doc={doc("implementation_plan.json")} content="{oops" mode="readable" />,
		);
		expect(container.querySelector("pre")?.textContent).toBe("{oops");
		rerender(<WorkingDocView doc={doc("run.log")} content="line" mode="readable" />);
		expect(container.querySelector("pre")?.textContent).toBe("line");
	});
});

describe("hasReadableView", () => {
	it("says which documents have a readable form for their content", () => {
		expect(hasReadableView(doc("implementation_plan.json"), "{}")).toBe(true);
		expect(hasReadableView(doc("implementation_plan.json"), "[]")).toBe(false);
		expect(hasReadableView(doc("requirements.json"), "{}")).toBe(true);
		expect(hasReadableView(doc("requirements.json"), "x")).toBe(false);
		expect(hasReadableView(doc("a.json"), "1")).toBe(true);
		expect(hasReadableView(doc("a.json"), "x")).toBe(false);
		expect(hasReadableView(doc("a.md"), "x")).toBe(true);
		expect(hasReadableView(doc("a.txt"), "x")).toBe(false);
	});
});
