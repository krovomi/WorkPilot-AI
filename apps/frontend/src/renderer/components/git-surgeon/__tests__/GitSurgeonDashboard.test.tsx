/**
 * @vitest-environment jsdom
 */
/**
 * The git history surgeon page: an analysis run, cancelled and reset, then
 * what weighs on the history (with severity, type, commit, file and size in
 * the app's language), the planned clean-up and the force-push warning. The
 * rewrite and branch panels have their own tests.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { HistoryIssue, SurgeryPlan } from "../../../../shared/types/git-surgeon";
import { useGitSurgeonStore } from "../../../stores/git-surgeon-store";
import { GitSurgeonDashboard } from "../GitSurgeonDashboard";

vi.mock("../GitRewritePanel", () => ({
	GitRewritePanel: ({ projectPath }: { projectPath: string }) => <p>{`rewrite of ${projectPath}`}</p>,
}));
vi.mock("../GitBranchesPanel", () => ({
	GitBranchesPanel: ({ projectPath }: { projectPath: string }) => <p>{`branches of ${projectPath}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`gitSurgeon:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

function issue(extra: Partial<HistoryIssue> = {}): HistoryIssue {
	return {
		issueType: "large_blob",
		severity: "HIGH",
		description: "A 12 MB video was committed",
		commitSha: "0123456789abcdef",
		filePath: "assets/demo.mp4",
		sizeBytes: 12.5 * 1024 * 1024,
		suggestedAction: "bfg_remove",
		...extra,
	};
}

function plan(extra: Partial<SurgeryPlan> = {}): SurgeryPlan {
	return {
		issues: [
			issue(),
			issue({ issueType: "messy_commits", severity: "low", commitSha: "fedcba9876543210", filePath: "", sizeBytes: 0, description: "5 fixup commits" }),
		],
		actions: [
			{ action: "bfg_remove", description: "Remove assets/demo.mp4 from every commit" },
			{ action: "squash", description: "Squash the fixups" },
		],
		estimatedSizeSavingsMb: 12.5,
		requiresForcePush: true,
		summary: "Two clean-ups, one rewrite",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useGitSurgeonStore.getState>>) {
	act(() => useGitSurgeonStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useGitSurgeonStore.setState({ phase: "idle", status: "", plan: null, error: null, ...actions });
});

describe("analysing the history", () => {
	it("asks for a project, keeps the analysis disabled and shows no panel without one", () => {
		render(<GitSurgeonDashboard />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		expect(screen.getByRole("button", { name: tr("actions.runScan") })).toHaveProperty("disabled", true);
		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
		expect(screen.queryByText(/rewrite of|branches of/)).toBeNull();
	});

	it("analyses the selected project, beside its rewrite and branch panels", () => {
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.getByText("rewrite of /repo")).toBeTruthy();
		expect(screen.getByText("branches of /repo")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows the analysis status and lets it be cancelled", () => {
		setStore({ phase: "scanning", status: "Walking 4,000 commits", plan: plan() });
		const { rerender } = render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.getByText("Walking 4,000 commits")).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("actions.reset") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "", plan: null });
		rerender(<GitSurgeonDashboard projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});

	it("says why an analysis failed", () => {
		setStore({ phase: "error", error: "not a git repository" });
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "not a git repository" }));
	});
});

describe("the clean-up plan", () => {
	it("counts the findings, the savings and the actions, warns of the force push, and resets", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(stat(tr("issues"))).toContain("2");
		expect(stat(tr("savings"))).toContain("12.5 MB");
		expect(stat(tr("plannedActions"))).toContain("2");
		expect(screen.getByRole("alert").textContent).toBe(tr("forcePushWarning"));
		expect(screen.getByText("Two clean-ups, one rewrite")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});

	it("shows each finding with its severity, type, commit, file and size", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<GitSurgeonDashboard projectPath="/repo" />);

		const video = screen.getByText("A 12 MB video was committed").closest(".wp-card") as HTMLElement;
		expect(video.className).toContain("wp-tone-orange");
		expect(video.textContent).toContain(tr("severities.high"));
		expect(video.textContent).toContain(tr("issueTypes.large_blob"));
		expect(video.textContent).toContain("01234567");
		expect(video.textContent).toContain("assets/demo.mp4");
		expect(video.textContent).toContain("12.50 MB");
		const fixups = screen.getByText("5 fixup commits").closest(".wp-card") as HTMLElement;
		expect(fixups.textContent).not.toContain("MB");
		expect(fixups.textContent).toContain(tr("severities.low"));
	});

	it("lists the planned actions by name", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("actionTypes.bfg_remove"))).toBeTruthy();
		expect(screen.getByText("Squash the fixups")).toBeTruthy();
	});

	it("names an unknown severity or action as it came, in amber", () => {
		setStore({
			phase: "complete",
			plan: plan({
				issues: [issue({ severity: "Spicy" })],
				actions: [{ action: "rebase_onto" as never, description: "" }],
			}),
		});
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.getByText("Spicy").closest(".wp-card")?.className).toContain("wp-tone-amber");
		expect(screen.getByText("rebase_onto")).toBeTruthy();
	});

	it("shows only the counts of a clean history, without warning", () => {
		setStore({
			phase: "complete",
			plan: plan({ issues: [], actions: [], requiresForcePush: false, summary: "", estimatedSizeSavingsMb: 0 }),
		});
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(screen.queryByRole("alert")).toBeNull();
		expect(screen.queryByText(tr("issuesTitle"))).toBeNull();
		expect(screen.queryByText(tr("kickers.actions"))).toBeNull();
		expect(stat(tr("savings"))).toContain("0.0 MB");
	});

	it("writes sizes the French way", async () => {
		setStore({ phase: "complete", plan: plan() });
		await act(() => i18n.changeLanguage("fr"));
		render(<GitSurgeonDashboard projectPath="/repo" />);

		expect(stat(tr("savings"))).toContain("12,5 Mo");
		expect(screen.getByText("12,50 Mo")).toBeTruthy();
		expect(screen.getByText("Élevée")).toBeTruthy();
	});
});
