/** @vitest-environment jsdom */
/**
 * VisualReviewCard, the rest of what it can show: a reading in progress, a
 * failed request, captures still waiting after a reading, more findings than
 * it lists, a finding or a diff it has no label for, a removed label, and a
 * mockup the comparison could not measure.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types";
import type { VisualFinding, VisualQaPayload, VisualQaRecord } from "../../../lib/agent-tools-api";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => (options ? `${key}:${JSON.stringify(options)}` : key),
	}),
}));

const store = vi.hoisted(() => ({
	byTask: {} as Record<string, unknown>,
	load: vi.fn(),
	run: vi.fn(),
	clear: vi.fn(),
}));

vi.mock("../../../stores/docintel-visual-store", () => ({
	useDocintelVisualStore: (select: (s: unknown) => unknown) =>
		select({ load: store.load, run: store.run, clear: store.clear, byTask: store.byTask }),
}));

import { VisualReviewCard } from "../VisualReviewCard";

const task = { id: "t1", specId: "001-orders" } as unknown as Task;

function record(over: Partial<VisualQaRecord> = {}): VisualQaRecord {
	return { captures: [], findings: [], diffs: [], mockups: [], skipped: "", generated_at: "", ...over };
}

function show(data: Partial<VisualQaPayload> | null, extra: Record<string, unknown> = {}, projectPath: string | null = "/p") {
	store.byTask = data
		? { t1: { busy: null, error: null, ...extra, data: { record: null, counts: null, captures: [], pending: 0, ...data } } }
		: {};
	return render(<VisualReviewCard task={task} projectPath={projectPath ?? undefined} />);
}

const capture = { path: "captures/task/web--home.png" } as VisualQaPayload["captures"][number];
const finding = (n: number, over: Partial<VisualFinding> = {}): VisualFinding => ({
	kind: "truncated",
	severity: "low",
	text: `label ${n}`,
	detail: "",
	capture: capture.path,
	...over,
});

beforeEach(() => {
	store.load.mockReset();
	store.run.mockReset();
	store.clear.mockReset();
});
afterEach(cleanup);

describe("VisualReviewCard", () => {
	it("asks for the task's captures, and forgets them when closed", () => {
		const view = show(null);
		expect(store.load).toHaveBeenCalledWith("t1", { projectDir: "/p", specId: "001-orders" });
		expect(view.container).toBeEmptyDOMElement();
		view.unmount();
		expect(store.clear).toHaveBeenCalledWith("t1");
	});

	it("asks nothing without a project", () => {
		const view = show({ captures: [capture] }, {}, null);
		expect(store.load).not.toHaveBeenCalled();
		expect(view.container).toBeEmptyDOMElement();
	});

	it("treats a skipped reading as no reading", () => {
		show({ captures: [capture], record: record({ skipped: "no-ocr" }) });
		expect(screen.getByText("tasks:visualReview.notRead")).toBeInTheDocument();
	});

	it("offers to read new captures after a reading, and holds the button while it reads", () => {
		show({ captures: [capture], pending: 2, record: record() }, { busy: "running", error: "OCR unavailable" });
		expect(screen.getByText('tasks:visualReview.pending:{"count":2}')).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent('tasks:visualReview.error:{"error":"OCR unavailable"}');
		const read = screen.getByRole("button", { name: "tasks:visualReview.read" });
		expect(read).toBeDisabled();
		// Nothing to expand: the reading found nothing.
		expect(screen.queryByText("tasks:visualReview.expand")).toBeNull();
	});

	it("reads the captures when asked", () => {
		show({ captures: [capture], pending: 1 });
		fireEvent.click(screen.getByRole("button", { name: "tasks:visualReview.read" }));
		expect(store.run).toHaveBeenCalledWith("t1", { projectDir: "/p", specId: "001-orders" });
	});

	it("lists twelve findings and counts the rest, with any kind or severity the server sends", () => {
		const findings = [
			finding(0, { kind: "brand-new-kind", severity: "critical" as never, detail: "near the footer", text: "" }),
			...Array.from({ length: 13 }, (_, n) => finding(n + 1)),
		];
		show({ captures: [capture], record: record({ findings }) });
		fireEvent.click(screen.getByText("tasks:visualReview.expand"));
		expect(screen.getByText("brand-new-kind")).toBeInTheDocument();
		expect(screen.getByText("tasks:visualReview.severity.critical")).toBeInTheDocument();
		expect(screen.getByText("(near the footer)")).toBeInTheDocument();
		expect(screen.getByText("label 11")).toBeInTheDocument();
		expect(screen.queryByText("label 12")).toBeNull();
		expect(screen.getByText('tasks:visualReview.more:{"count":2}')).toBeInTheDocument();
		fireEvent.click(screen.getByText("tasks:visualReview.collapse"));
		expect(screen.queryByText("label 1")).toBeNull();
	});

	it("names a diff by its key when it has no route, and lists the removed labels", () => {
		show({
			captures: [capture],
			record: record({
				diffs: [
					{ key: "android|home", route: "", locale: "", removed: ["Logout"], changed: [], added: [] },
					{ key: "web|same", route: "/same", locale: "en", removed: [], changed: [], added: [] },
				] as unknown as VisualQaRecord["diffs"],
			}),
		});
		expect(screen.getByText('tasks:visualReview.badge.diffs:{"count":1}')).toBeInTheDocument();
		fireEvent.click(screen.getByText("tasks:visualReview.expand"));
		expect(screen.getByText("android|home")).toBeInTheDocument();
		expect(screen.getByText("Logout")).toBeInTheDocument();
		expect(screen.queryByText(/\/same/)).toBeNull();
	});

	it("shows a compared mockup it could not measure as 0 of 0, and skips the others", () => {
		show({
			captures: [capture],
			record: record({
				mockups: [
					{ source: "a.png", kind: "image", status: "compared", frame: "Home" },
					{ source: "b.png", kind: "image", status: "unreadable", frame: "Cart" },
				] as unknown as VisualQaRecord["mockups"],
			}),
		});
		fireEvent.click(screen.getByText("tasks:visualReview.expand"));
		expect(screen.getByText("Home")).toBeInTheDocument();
		expect(screen.getByText(/tasks:visualReview.coverage:\{"percent":0,"matched":0,"total":0\}/)).toBeInTheDocument();
		expect(screen.queryByText("tasks:visualReview.missing")).toBeNull();
		expect(screen.queryByText("Cart")).toBeNull();
	});
});
