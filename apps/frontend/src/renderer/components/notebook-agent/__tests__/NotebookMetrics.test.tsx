/**
 * The notebook history: one row per month read from main for the project
 * shown, nothing when there is no project, no history or the read fails, and
 * never the answer of a project the page has left.
 */
import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { NotebookMonth } from "../../../../shared/types/notebook-agent";
import { formatAppMonth } from "../../../lib/date-format";
import { NotebookMetrics } from "../NotebookMetrics";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`notebookAgent:${key}`, options);
const getNotebookMetrics = vi.fn();

const MONTHS: NotebookMonth[] = [
	{ month: "2026-10", notebooks: 3, findings: 5, runs: 2, meanScore: 81, extracted: 4 },
	{ month: "2026-11", notebooks: 6, findings: 1, runs: 0, meanScore: null, extracted: 0 },
];

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	const promise = new Promise<T>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

beforeEach(async () => {
	await i18n.changeLanguage("en");
	getNotebookMetrics.mockReset();
	Object.assign(window.electronAPI, { getNotebookMetrics });
});

describe("NotebookMetrics", () => {
	it("shows one row per month, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		getNotebookMetrics.mockResolvedValue(MONTHS);
		render(<NotebookMetrics projectPath="/repo" />);
		expect(await screen.findByText(tr("metrics.title"))).toBeInTheDocument();
		expect(getNotebookMetrics).toHaveBeenCalledWith({ projectPath: "/repo" });
		expect(screen.getByRole("columnheader", { name: tr("metrics.findings") })).toBeInTheDocument();

		const [, october, november] = screen.getAllByRole("row");
		expect(within(october).getAllByRole("cell").map((c) => c.textContent)).toEqual([
			formatAppMonth("2026-10", "short"),
			"3",
			"5",
			"2",
			tr("metrics.percent", { value: 81 }),
			"4",
		]);
		// A month without a scored run shows a dash, not 0 %.
		expect(within(november).getAllByRole("cell")[4]).toHaveTextContent("—");
	});

	it("shows nothing without a project, without history or when the read fails", async () => {
		const noProject = render(<NotebookMetrics projectPath={undefined} />);
		expect(noProject.container).toBeEmptyDOMElement();
		expect(getNotebookMetrics).not.toHaveBeenCalled();
		noProject.unmount();

		getNotebookMetrics.mockResolvedValueOnce({ error: "not a list" });
		const odd = render(<NotebookMetrics projectPath="/repo" />);
		await act(async () => undefined);
		expect(odd.container).toBeEmptyDOMElement();
		odd.unmount();

		getNotebookMetrics.mockRejectedValueOnce(new Error("disk"));
		const failed = render(<NotebookMetrics projectPath="/repo" />);
		await act(async () => undefined);
		expect(failed.container).toBeEmptyDOMElement();
	});

	it("clears the rows when the project goes away", async () => {
		getNotebookMetrics.mockResolvedValue(MONTHS);
		const view = render(<NotebookMetrics projectPath="/repo" />);
		await screen.findByText(tr("metrics.title"));
		view.rerender(<NotebookMetrics projectPath={undefined} />);
		expect(view.container).toBeEmptyDOMElement();
	});

	it("drops the answer, or the failure, of a project the page has left", async () => {
		const late = deferred<NotebookMonth[]>();
		getNotebookMetrics.mockReturnValueOnce(late.promise).mockReturnValueOnce(new Promise(() => undefined));
		const view = render(<NotebookMetrics projectPath="/old" />);
		view.rerender(<NotebookMetrics projectPath="/new" />);
		await act(async () => late.resolve(MONTHS));
		expect(view.container).toBeEmptyDOMElement();

		let fail: (error: unknown) => void = () => undefined;
		getNotebookMetrics.mockReturnValueOnce(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		view.rerender(<NotebookMetrics projectPath="/third" />);
		view.unmount();
		await act(async () => fail(new Error("late")));
		expect(getNotebookMetrics).toHaveBeenCalledTimes(3);
	});
});
