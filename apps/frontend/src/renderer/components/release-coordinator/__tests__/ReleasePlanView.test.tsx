/**
 * @vitest-environment jsdom
 */
/**
 * The release plan page: a plan run, cancelled and reset, then each service's
 * next version, the gates passed out of all, and a summary only when a
 * version moves; the release train below it has its own test.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { ReleaseTrainPlan, ServiceRelease } from "../../../../shared/types/release-coordinator";
import { useReleaseCoordinatorStore } from "../../../stores/release-coordinator-store";
import { ReleasePlanView } from "../ReleasePlanView";

vi.mock("../ReleaseTrainPanel", () => ({
	ReleaseTrainPanel: ({ projectPath }: { projectPath: string }) => <p>{`train of ${projectPath}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`releaseCoordinator:${key}`, options);
const actions = { startPlan: vi.fn(), cancelPlan: vi.fn(), reset: vi.fn() };
const v = (major: number, minor: number, patch: number) => ({ major, minor, patch, prerelease: "" });

function service(name: string, bumpType: ServiceRelease["bumpType"], entries: string[] = []): ServiceRelease {
	return {
		name,
		currentVersion: v(1, 2, 3),
		nextVersion: bumpType === "major" ? v(2, 0, 0) : bumpType === "minor" ? v(1, 3, 0) : v(1, 2, 3),
		bumpType,
		changelogEntries: entries,
		dependencies: [],
		gates: {},
	};
}

function plan(extra: Partial<ReleaseTrainPlan> = {}): ReleaseTrainPlan {
	return {
		id: "p1",
		services: [service("auth", "major", ["feat!: drop v1"]), service("web", "minor", ["feat: a", "feat: b"]), service("docs", "none")],
		status: "gate_check",
		gates: [
			{ name: "Tests", status: "passed", message: "" },
			{ name: "Security", status: "failed", message: "2 high findings" },
		],
		allGatesPassed: false,
		summary: "Ship auth 2.0.0 then web 1.3.0",
		createdAt: "2026-12-01T10:00:00Z",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useReleaseCoordinatorStore.getState>>) {
	act(() => useReleaseCoordinatorStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useReleaseCoordinatorStore.setState({ phase: "idle", status: "", plan: null, error: null, ...actions });
});

describe("planning a release", () => {
	it("asks for a project, keeps planning disabled and shows no train without one", () => {
		render(<ReleasePlanView />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		const run = screen.getByRole("button", { name: tr("actions.runPlan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startPlan).not.toHaveBeenCalled();
		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
		expect(screen.queryByText(/train of/)).toBeNull();
	});

	it("plans the selected project and shows its release train", () => {
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		expect(screen.getByText("train of /repo")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runPlan") }));
		expect(actions.startPlan).toHaveBeenCalledWith("/repo");
	});

	it("shows the planning status, lets it be cancelled and hides the reset", () => {
		setStore({ phase: "planning", status: "Reading commits", plan: plan() });
		const { rerender } = render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText("Reading commits")).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("actions.reset") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelPlan).toHaveBeenCalled();

		setStore({ status: "", plan: null });
		rerender(<ReleasePlanView projectPath="/repo" />);
		expect(screen.getByText(tr("actions.planning"))).toBeTruthy();
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});

	it("says why a plan failed, without the idle invitation", () => {
		setStore({ phase: "error", error: "no git history" });
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "no git history" }));
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});
});

describe("the plan", () => {
	it("counts the services, those to release and the gates passed, with its status", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<ReleasePlanView projectPath="/repo" />);

		expect(stat(tr("services"))).toContain("3");
		expect(stat(tr("kickers.bumped"))).toContain("2");
		expect(stat(tr("gates"))).toContain("1/2");
		expect(stat(tr("status"))).toContain(tr("statuses.gate_check"));
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});

	it("shows each gate with its status and message", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText("Tests")).toBeTruthy();
		expect(screen.getByText(tr("gateStatuses.passed"))).toBeTruthy();
		expect(screen.getByText(tr("gateStatuses.failed"))).toBeTruthy();
		expect(screen.getByText("2 high findings")).toBeTruthy();
	});

	it("shows each service's version change, its bump and its changelog count, then the summary", () => {
		setStore({ phase: "complete", plan: plan() });
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText("1.2.3 → 2.0.0")).toBeTruthy();
		expect(screen.getByText("1.2.3 → 1.3.0")).toBeTruthy();
		expect(screen.getByText(tr("bumpTypes.major"))).toBeTruthy();
		expect(screen.getByText(tr("bumpTypes.none"))).toBeTruthy();
		expect(screen.getByText(tr("changelogCount", { count: 1 }))).toBeTruthy();
		expect(screen.getByText(tr("changelogCount", { count: 2 }))).toBeTruthy();
		expect(screen.getByText("Ship auth 2.0.0 then web 1.3.0")).toBeTruthy();
	});

	it("says nothing moves when no service changes version, and gives no gate section without gates", () => {
		setStore({
			phase: "complete",
			plan: plan({ services: [service("docs", "none")], gates: [], status: "released" }),
		});
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText(tr("noVersionChanges"))).toBeTruthy();
		expect(screen.queryByText("Ship auth 2.0.0 then web 1.3.0")).toBeNull();
		expect(screen.queryByText(tr("kickers.gates"))).toBeNull();
		expect(stat(tr("gates"))).toContain("0/0");
		expect(stat(tr("kickers.bumped"))).toContain("0");
	});

	it("says no service was found, and names an unknown status as it came", () => {
		setStore({
			phase: "complete",
			plan: plan({ services: [], status: "frozen" as ReleaseTrainPlan["status"] }),
		});
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText(tr("noServicesTitle"))).toBeTruthy();
		expect(stat(tr("status"))).toContain("frozen");
	});

	it("names an unknown gate status or bump as it came", () => {
		setStore({
			phase: "complete",
			plan: plan({
				services: [{ ...service("api", "patch"), bumpType: "hotfix" as ServiceRelease["bumpType"] }],
				gates: [{ name: "Perf", status: "flaky" as never, message: "" }],
			}),
		});
		render(<ReleasePlanView projectPath="/repo" />);

		expect(screen.getByText("hotfix")).toBeTruthy();
		expect(screen.getByText("flaky")).toBeTruthy();
	});
});
