/**
 * @vitest-environment jsdom
 */
/**
 * Une ligne du journal d'une tâche : l'outil qui tourne puis qui a fini, une
 * erreur, un statut, un message avec sa sortie repliable, et le surlignage de
 * la recherche, qui ouvre la sortie quand c'est le seul endroit touché.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { TaskLogEntry } from "../../../../shared/types";
import { buildLogMatcher } from "../../../../shared/utils/task-logs-search";
import { LogEntry } from "../TaskLogEntry";

function entry(overrides: Partial<TaskLogEntry>): TaskLogEntry {
	return {
		timestamp: "2026-12-04T09:30:00Z",
		type: "text",
		content: "",
		phase: "coding",
		...overrides,
	} as TaskLogEntry;
}

function search(query: string) {
	return buildLogMatcher({ query }).matcher;
}

describe("LogEntry tools", () => {
	it.each([
		["Read", "Reading"],
		["Glob", "Searching files"],
		["Grep", "Searching code"],
		["Edit", "Editing"],
		["Write", "Writing"],
		["Bash", "Running"],
		["WebFetch", "WebFetch"],
	])("names the %s tool while it runs", (tool, label) => {
		render(
			<LogEntry
				entry={entry({ type: "tool_start", tool_name: tool, tool_input: "src/app.ts" })}
			/>,
		);
		expect(screen.getByText(label)).toBeInTheDocument();
		expect(screen.getByTitle("src/app.ts")).toHaveTextContent("src/app.ts");
	});

	it("shows a running tool without input, with its sub-phase", () => {
		render(
			<LogEntry
				entry={entry({ type: "tool_start", tool_name: "Bash", subphase: "CONTEXT GATHERING" })}
			/>,
		);
		expect(screen.getByText("Running")).toBeInTheDocument();
		expect(screen.getByText("CONTEXT GATHERING")).toBeInTheDocument();
	});

	it("folds a finished tool's output until asked", () => {
		render(
			<LogEntry
				entry={entry({ type: "tool_end", tool_name: "Read", detail: "line one\nline two" })}
			/>,
		);
		expect(screen.getByText("Done")).toBeInTheDocument();
		expect(screen.queryByText(/line one/)).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Show output" }));
		expect(screen.getByText(/line one/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Hide output" }));
		expect(screen.queryByText(/line one/)).not.toBeInTheDocument();
	});

	it("has nothing to unfold for a tool that printed nothing", () => {
		render(<LogEntry entry={entry({ type: "tool_end", tool_name: "Grep" })} />);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("shows a tool line with no tool name as a message", () => {
		render(<LogEntry entry={entry({ type: "tool_start", content: "tool started" })} />);
		expect(screen.getByText("tool started")).toBeInTheDocument();
	});
});

describe("LogEntry statuses", () => {
	it("shows an error and unfolds its trace", () => {
		const { container } = render(
			<LogEntry
				entry={entry({
					type: "error",
					content: "Build failed",
					detail: "Traceback: boom",
					subphase: "BUILD",
				})}
			/>,
		);
		expect(screen.getByText("Build failed")).toBeInTheDocument();
		expect(screen.getByText("BUILD")).toBeInTheDocument();

		const toggle = screen.getByRole("button");
		fireEvent.click(toggle);
		expect(container.querySelector("pre")).toHaveTextContent("Traceback: boom");
		fireEvent.click(toggle);
		expect(container.querySelector("pre")).toBeNull();
	});

	it("shows an error without a trace", () => {
		render(<LogEntry entry={entry({ type: "error", content: "Stopped" })} />);
		expect(screen.getByText("Stopped")).toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it.each([
		["success", "Subtask done"],
		["warning", "Slow test"],
		["info", "Using cache"],
	] as const)("shows a %s line", (type, content) => {
		render(<LogEntry entry={entry({ type, content })} />);
		expect(screen.getByText(content)).toBeInTheDocument();
	});

	it.each([
		["⏳ Waiting for the API", "Waiting for the API", "lucide-hourglass"],
		["🧠 Thinking harder", "Thinking harder", "lucide-brain"],
		["📐 Measuring the plan", "Measuring the plan", "lucide-ruler"],
		["📊 Usage report", "Usage report", "lucide-info"],
		["⚠️ Rate limited", "Rate limited", "lucide-triangle-alert"],
		["⚠ Rate limited again", "Rate limited again", "lucide-triangle-alert"],
	])("turns the marker of %j into an icon", (content, text, icon) => {
		const { container } = render(<LogEntry entry={entry({ content })} />);
		const line = container.querySelector(".whitespace-pre-wrap") as HTMLElement;
		expect(line).toHaveTextContent(text);
		expect(line.textContent).toBe(text);
		expect(line.querySelector("svg")).toHaveClass(icon);
	});
});

describe("LogEntry messages", () => {
	it("dates a message and folds its detail behind More", () => {
		render(
			<LogEntry entry={entry({ content: "Planning", detail: "Full plan", subphase: "PLAN" })} />,
		);
		expect(screen.getByText("PLAN")).toBeInTheDocument();
		expect(screen.getByText(/2026/)).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "More" }));
		expect(screen.getByText("Full plan")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Less" }));
		expect(screen.queryByText("Full plan")).not.toBeInTheDocument();
	});

	it("leaves the time out when the timestamp cannot be read", () => {
		const { container } = render(
			<LogEntry entry={entry({ content: "Planning", timestamp: "not a time" })} />,
		);
		expect(container.querySelector(".tabular-nums")).toBeEmptyDOMElement();
	});
});

describe("LogEntry search", () => {
	it("marks every hit, at the start, in the middle and at the end", () => {
		const { container } = render(
			<LogEntry
				entry={entry({ content: "test the test of a test" })}
				matcher={search("test")}
			/>,
		);
		const marks = Array.from(container.querySelectorAll("mark")).map((m) => m.textContent);
		expect(marks).toEqual(["test", "test", "test"]);
		expect(container.querySelector(".whitespace-pre-wrap")).toHaveTextContent(
			"test the test of a test",
		);
	});

	it("marks a hit in the middle of the text", () => {
		const { container } = render(
			<LogEntry entry={entry({ content: "the test runs" })} matcher={search("test")} />,
		);
		expect(container.querySelector("mark")).toHaveTextContent("test");
		expect(container.querySelector(".whitespace-pre-wrap")).toHaveTextContent(
			"the test runs",
		);
	});

	it("leaves text without a hit as it is", () => {
		const { container } = render(
			<LogEntry entry={entry({ content: "nothing here" })} matcher={search("absent")} />,
		);
		expect(container.querySelector("mark")).toBeNull();
		expect(screen.getByText("nothing here")).toBeInTheDocument();
	});

	it("opens the output when the hit is only there", () => {
		render(
			<LogEntry
				entry={entry({ type: "tool_end", tool_name: "Bash", detail: "3 tests failed" })}
				matcher={search("failed")}
			/>,
		);
		expect(screen.getByRole("button", { name: "Hide output" })).toBeInTheDocument();
		expect(screen.getByText("failed").tagName).toBe("MARK");
	});

	it("keeps the output folded when the visible line already shows the hit", () => {
		render(
			<LogEntry
				entry={entry({ content: "failed once", detail: "failed twice" })}
				matcher={search("failed")}
			/>,
		);
		expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
	});

	it("keeps the output folded when nothing in it matches, and marks the input", () => {
		render(
			<LogEntry
				entry={entry({
					type: "tool_start",
					tool_name: "Read",
					tool_input: "src/app.ts",
					detail: "contents",
				})}
				matcher={search("app")}
			/>,
		);
		expect(screen.getByText("app").tagName).toBe("MARK");
	});

	it("has nothing to mark in an empty line", () => {
		const { container } = render(
			<LogEntry entry={entry({ type: "success" })} matcher={search("x")} />,
		);
		expect(container.querySelector("mark")).toBeNull();
	});
});
