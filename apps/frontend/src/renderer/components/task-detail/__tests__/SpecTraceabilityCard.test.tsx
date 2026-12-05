/** @vitest-environment jsdom */
/**
 * SpecTraceabilityCard, beyond the requirement links: when it asks for the
 * traceability, the open questions of the spec, the requirements no subtask
 * claims, the references to requirements the spec does not have, and a spec
 * whose coverage cannot be measured.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types";
import type { TraceabilityPayload } from "../../../lib/agent-tools-api";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}:${JSON.stringify(options)}` : key,
	}),
}));

const store = vi.hoisted(() => ({
	byTask: {} as Record<string, { traceability: unknown }>,
	load: vi.fn(),
	clear: vi.fn(),
}));

vi.mock("../../../stores/spec-traceability-store", () => ({
	useSpecTraceabilityStore: (select: (s: unknown) => unknown) =>
		select({ load: store.load, clear: store.clear, byTask: store.byTask }),
}));

import { SpecTraceabilityCard } from "../SpecTraceabilityCard";

const task = { id: "t1", specId: "001-orders", specsPath: "/p/specs/001" } as unknown as Task;

function payload(over: Partial<TraceabilityPayload> = {}, coverage: Record<string, unknown> = {}): TraceabilityPayload {
	return {
		spec: "001-orders",
		requirements: [],
		openQuestions: [],
		links: null,
		...over,
		coverage: {
			applicable: true,
			reason: "",
			percent: 100,
			covered: {},
			uncovered: [],
			unknownRefs: {},
			summary: "",
			...coverage,
		},
	} as TraceabilityPayload;
}

beforeEach(() => {
	store.byTask = {};
	store.load.mockReset();
	store.clear.mockReset();
});
afterEach(cleanup);

function show(data: TraceabilityPayload | null, projectPath: string | null = "/p") {
	if (data) store.byTask = { t1: { traceability: data } };
	return render(<SpecTraceabilityCard task={task} projectPath={projectPath ?? undefined} />);
}

const requirement = (id: string) => ({ id, title: id }) as TraceabilityPayload["requirements"][number];

describe("SpecTraceabilityCard", () => {
	it("asks for the task's traceability, and forgets it when closed", () => {
		const view = show(null);
		expect(store.load).toHaveBeenCalledWith({
			taskId: "t1",
			specDir: "/p/specs/001",
			projectDir: "/p",
			specId: "001-orders",
		});
		expect(view.container).toBeEmptyDOMElement();
		view.unmount();
		expect(store.clear).toHaveBeenCalledWith("t1");
	});

	it("asks for nothing without a project", () => {
		const view = show(payload({ openQuestions: [{ line: 1, question: "Why?", section: "" }] }), null);
		expect(store.load).not.toHaveBeenCalled();
		expect(view.container).toBeEmptyDOMElement();
	});

	it("lists the open questions, with their section, and one left blank", () => {
		show(
			payload({
				openQuestions: [
					{ line: 3, question: "Which currency?", section: "Pricing" },
					{ line: 9, question: "", section: "" },
				],
			}),
		);
		expect(screen.getByText('traceability:badge.questions:{"count":2}')).toBeInTheDocument();
		fireEvent.click(screen.getByText("traceability:expand"));
		expect(screen.getByText("Which currency?")).toBeInTheDocument();
		expect(screen.getByText("(Pricing)")).toBeInTheDocument();
		expect(screen.getByText("traceability:questions.unspecified")).toBeInTheDocument();
		fireEvent.click(screen.getByText("traceability:collapse"));
		expect(screen.queryByText("Which currency?")).toBeNull();
	});

	it("names the requirements no subtask claims and the references the spec does not have", () => {
		show(
			payload(
				{ requirements: [requirement("FR-001"), requirement("FR-002"), requirement("FR-003")] },
				{ uncovered: ["FR-002", "FR-003"], unknownRefs: { "FR-099": ["s1"] }, percent: null },
			),
		);
		expect(screen.getByText('traceability:badge.uncovered:{"count":2}')).toBeInTheDocument();
		expect(
			screen.getByText('traceability:coverage.summary:{"covered":1,"total":3,"percent":0}'),
		).toBeInTheDocument();
		fireEvent.click(screen.getByText("traceability:expand"));
		expect(screen.getByText("traceability:uncovered.title")).toBeInTheDocument();
		expect(screen.getByText("FR-002")).toBeInTheDocument();
		expect(screen.getByText("traceability:unknown.title")).toBeInTheDocument();
		expect(screen.getByText("FR-099")).toBeInTheDocument();
	});

	it("leaves coverage out when it cannot be measured", () => {
		show(
			payload(
				{ openQuestions: [{ line: 1, question: "Scope?", section: "" }] },
				{ applicable: false, uncovered: ["FR-001"], unknownRefs: { "FR-9": [] } },
			),
		);
		expect(screen.queryByText(/coverage\.summary/)).toBeNull();
		expect(screen.queryByText(/badge\.uncovered/)).toBeNull();
		fireEvent.click(screen.getByText("traceability:expand"));
		expect(screen.queryByText("traceability:unknown.title")).toBeNull();
	});

	it("stays away when the spec, the plan and the code agree", () => {
		const view = show(payload({ requirements: [requirement("FR-001")] }));
		expect(view.container).toBeEmptyDOMElement();
	});
});
