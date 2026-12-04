/**
 * The blast radius page: the targets typed are sent to main for the root
 * shown, and the page shows the analysis running, its failure, or what the
 * change reaches. A report is shown only for the root it read, so another
 * project's report never answers for this one.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BlastRadiusReport } from "../../../../preload/api/modules/blast-radius-api";
import i18n from "../../../../shared/i18n";
import { useBlastRadiusStore } from "../../../stores/blast-radius-store";
import { BlastRadiusView } from "../BlastRadiusView";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`blastRadius:${key}`, options);
const analyzeBlastRadius = vi.fn();

const REPORT: BlastRadiusReport = {
	targets: ["src/core/client.ts"],
	dependents: [
		{ source: "src/api/orders.ts", target: "src/core/client.ts", kind: "import" },
		{ source: "src/api/users.ts", target: "src/core/client.ts", kind: "import" },
	],
	tests: ["tests/client.test.ts"],
	flags: ["FEATURE_NEW_CLIENT"],
	score: "high",
	total_dependents: 2,
	explanation: [],
};

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const rootField = () => screen.getByLabelText(tr("projectRoot")) as HTMLInputElement;
const targetsField = () => screen.getByLabelText(tr("targets")) as HTMLTextAreaElement;
const analyzeButton = () => screen.getByRole("button", { name: tr("analyze") });

async function analyze(targets: string) {
	fireEvent.change(targetsField(), { target: { value: targets } });
	await act(async () => {
		fireEvent.click(analyzeButton());
	});
}

beforeEach(async () => {
	await i18n.changeLanguage("en");
	analyzeBlastRadius.mockReset();
	Object.assign(window.electronAPI, { analyzeBlastRadius });
	act(() => {
		useBlastRadiusStore.setState({ root: null, report: null, loading: false, error: null });
	});
});

describe("BlastRadiusView", () => {
	it("starts on the project's root and waits for targets", () => {
		render(<BlastRadiusView projectRoot="/repo" />);
		expect(rootField().value).toBe("/repo");
		expect(screen.getByText(tr("emptyTitle"))).toBeInTheDocument();
		expect(analyzeButton()).toBeDisabled();
		fireEvent.change(targetsField(), { target: { value: "src/a.ts" } });
		expect(analyzeButton()).toBeEnabled();
		fireEvent.change(rootField(), { target: { value: "   " } });
		expect(analyzeButton()).toBeDisabled();
	});

	it("starts empty without a project", () => {
		render(<BlastRadiusView />);
		expect(rootField().value).toBe("");
	});

	it("sends each target once trimmed, then shows what the change reaches", async () => {
		analyzeBlastRadius.mockResolvedValue(REPORT);
		render(<BlastRadiusView projectRoot="/repo" />);
		fireEvent.change(rootField(), { target: { value: " /repo " } });
		await analyze(" src/core/client.ts ,\n\nsrc/utils/hash.ts\n");
		expect(analyzeBlastRadius).toHaveBeenCalledWith("/repo", ["src/core/client.ts", "src/utils/hash.ts"]);

		expect(screen.getAllByText(tr("scoreLevels.high"))).toHaveLength(2);
		expect(screen.getByText(tr("score"), { selector: ".wp-stat > span" })).toBeInTheDocument();
		expect(screen.getByText("FEATURE_NEW_CLIENT")).toBeInTheDocument();
		const dependents = screen.getByText(tr("dependentFiles")).parentElement as HTMLElement;
		expect(within(dependents).getByText("src/api/orders.ts")).toBeInTheDocument();
		expect(within(dependents).getAllByText("src/core/client.ts")).toHaveLength(2);
		expect(screen.getByText("tests/client.test.ts")).toBeInTheDocument();
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});

	it("does not send a list made only of separators", async () => {
		render(<BlastRadiusView projectRoot="/repo" />);
		await analyze(" , \n ,");
		expect(analyzeBlastRadius).not.toHaveBeenCalled();
	});

	it("says when no target is a file of the project, and leaves out the empty sections", async () => {
		analyzeBlastRadius.mockResolvedValue({ ...REPORT, targets: [], dependents: [], tests: [], flags: [], score: "low", total_dependents: 0 });
		render(<BlastRadiusView projectRoot="/repo" />);
		await analyze("nope.ts");
		expect(screen.getByText(tr("noValidTargets"))).toBeInTheDocument();
		expect(screen.queryByText(tr("dependentFiles"))).toBeNull();
		expect(screen.queryByText(tr("testFiles"))).toBeNull();
		expect(screen.queryByText(tr("flags"))).toBeNull();
	});

	it("shows the analysis running, then main's reason when it fails", async () => {
		const run = deferred<BlastRadiusReport>();
		analyzeBlastRadius.mockReturnValue(run.promise);
		render(<BlastRadiusView projectRoot="/repo" />);
		await analyze("src/a.ts");
		expect(screen.getByRole("button", { name: tr("analyzing") })).toBeDisabled();
		await act(async () => run.reject(new Error("The project root is not in an open project.")));
		expect(screen.getByRole("alert")).toHaveTextContent("The project root is not in an open project.");
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});

	it("says the analysis failed, in the app's language, when main gives no reason", async () => {
		await i18n.changeLanguage("fr");
		analyzeBlastRadius.mockRejectedValueOnce("socket closed").mockRejectedValueOnce(new Error(""));
		render(<BlastRadiusView projectRoot="/repo" />);
		await analyze("src/a.ts");
		expect(screen.getByRole("alert")).toHaveTextContent(tr("failed"));
		expect(tr("failed")).not.toBe(i18n.t("blastRadius:failed", { lng: "en" }));
		await act(async () => {
			fireEvent.click(analyzeButton());
		});
		expect(screen.getByRole("alert")).toHaveTextContent(tr("failed"));
	});

	it("does not show another project's report, and shows it again back on its project", async () => {
		analyzeBlastRadius.mockResolvedValue(REPORT);
		const view = render(<BlastRadiusView projectRoot="/repo" />);
		await analyze("src/core/client.ts");
		expect(screen.getByText("tests/client.test.ts")).toBeInTheDocument();

		view.rerender(<BlastRadiusView projectRoot="/other" />);
		expect(rootField().value).toBe("/other");
		expect(targetsField().value).toBe("");
		expect(screen.queryByText("tests/client.test.ts")).toBeNull();
		expect(screen.getByText(tr("emptyTitle"))).toBeInTheDocument();

		view.rerender(<BlastRadiusView projectRoot="/repo" />);
		expect(screen.getByText("tests/client.test.ts")).toBeInTheDocument();
		// A root typed by hand is another question: the report steps aside.
		fireEvent.change(rootField(), { target: { value: "/repo/packages/api" } });
		expect(screen.queryByText("tests/client.test.ts")).toBeNull();
	});

	it("forgets the last analysis when cleared", async () => {
		analyzeBlastRadius.mockResolvedValue(REPORT);
		render(<BlastRadiusView projectRoot="/repo" />);
		await analyze("src/core/client.ts");
		act(() => useBlastRadiusStore.getState().clear());
		expect(screen.getByText(tr("emptyTitle"))).toBeInTheDocument();
		expect(useBlastRadiusStore.getState()).toMatchObject({ root: null, report: null, error: null });
	});
});
