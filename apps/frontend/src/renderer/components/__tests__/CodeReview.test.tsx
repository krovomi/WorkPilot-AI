/**
 * The code review page sends the basket to main's static review and shows
 * only the answer of the latest request: a new run or a project switch
 * discards an older one.
 */
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";

type WorkspaceProps = {
	onReview: (diff: string) => Promise<void>;
	result: unknown;
	loading: boolean;
	error: string | null;
};
const workspace = vi.hoisted(() => ({ props: undefined as unknown as WorkspaceProps }));
vi.mock("../code-review/ReviewWorkspace", () => ({
	ReviewWorkspace: (props: WorkspaceProps) => {
		workspace.props = props;
		return (
			<div data-testid="workspace">
				{props.loading ? "loading" : ""}
				{props.error ?? ""}
				{props.result ? "result" : ""}
			</div>
		);
	},
}));

import { CodeReview } from "../CodeReview";

const runCodeInsights = vi.fn();

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

beforeEach(async () => {
	runCodeInsights.mockReset();
	Object.assign(window.electronAPI, { runCodeInsights });
	await i18n.changeLanguage("en");
});

describe("CodeReview", () => {
	it("reviews a diff through main and shows the report", async () => {
		runCodeInsights.mockResolvedValue({ score: 90, issues: [], passed: true });
		render(<CodeReview projectId="p1" />);
		await act(async () => workspace.props.onReview("diff"));
		expect(runCodeInsights).toHaveBeenCalledWith({ action: "review", text: "diff" });
		expect(workspace.props).toMatchObject({ loading: false, error: null, result: { score: 90 } });
	});

	it("shows the error of main, or a translated one", async () => {
		render(<CodeReview projectId="p1" />);
		runCodeInsights.mockRejectedValueOnce(new Error("backend down"));
		await act(async () => workspace.props.onReview("diff"));
		expect(screen.getByTestId("workspace")).toHaveTextContent("backend down");

		await i18n.changeLanguage("fr");
		runCodeInsights.mockRejectedValueOnce(new Error(""));
		await act(async () => workspace.props.onReview("diff"));
		expect(workspace.props.error).toBe(i18n.t("codeReview:errors.reviewFailed"));
		expect(workspace.props.error).not.toBe("codeReview:errors.reviewFailed");

		runCodeInsights.mockRejectedValueOnce("socket closed");
		await act(async () => workspace.props.onReview("diff"));
		expect(workspace.props.error).toBe(i18n.t("codeReview:errors.reviewFailed"));
	});

	it("keeps only the answer of the latest run", async () => {
		const first = deferred<unknown>();
		const second = deferred<unknown>();
		runCodeInsights.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
		render(<CodeReview projectId="p1" />);
		let runs: Promise<void>[] = [];
		act(() => {
			runs = [workspace.props.onReview("one"), workspace.props.onReview("two")];
		});
		expect(workspace.props.loading).toBe(true);
		second.resolve({ score: 2, issues: [], passed: false });
		first.reject(new Error("late failure"));
		await act(async () => Promise.allSettled(runs));
		expect(workspace.props).toMatchObject({ loading: false, error: null, result: { score: 2 } });
	});

	it("ignores an older report that arrives after the latest one", async () => {
		const first = deferred<unknown>();
		runCodeInsights.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ score: 7, issues: [], passed: true });
		render(<CodeReview projectId="p1" />);
		let runs: Promise<void>[] = [];
		act(() => {
			runs = [workspace.props.onReview("one"), workspace.props.onReview("two")];
		});
		first.resolve({ score: 1, issues: [], passed: false });
		await act(async () => Promise.allSettled(runs));
		expect(workspace.props.result).toMatchObject({ score: 7 });
	});

	it("drops the answer of the previous project", async () => {
		const pending = deferred<unknown>();
		runCodeInsights.mockReturnValueOnce(pending.promise);
		const view = render(<CodeReview projectId="p1" />);
		let run: Promise<void> = Promise.resolve();
		act(() => {
			run = workspace.props.onReview("diff");
		});
		view.rerender(<CodeReview projectId="p2" />);
		expect(workspace.props.loading).toBe(false);
		pending.resolve({ score: 1, issues: [], passed: false });
		await act(async () => run);
		expect(workspace.props.result).toBeNull();
	});
});
