/**
 * @vitest-environment jsdom
 */
/**
 * The onboarding guide tab: an intro before any scan, the scan run and
 * cancelled, then the steps of the generated path with the one picked shown on
 * the right (its lines or its text, its commands, and the summary on the last
 * step), in the app's language; a missing project or a failed scan is said.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { OnboardingGuide } from "../../../../shared/types/onboarding";
import { useOnboardingAgentStore } from "../../../stores/onboarding-agent-store";
import { OnboardingGuideView } from "../OnboardingGuideView";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`onboardingAgent:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

const guide: OnboardingGuide = {
	projectName: "Shop",
	techStack: ["C# / .NET", "React"],
	totalEstimatedMinutes: 45,
	generatedAt: "2026-11-29",
	summary: "You are ready.",
	summaryI18n: { key: "missing.summary.key", fallback: "You are ready to ship.", params: {} },
	steps: [
		{
			section: "setup",
			title: "Install the tools",
			content: "Install .NET and Node.",
			commands: ["dotnet restore", "pnpm install"],
			estimatedMinutes: 15,
			lines: [{ key: "", fallback: "Install the .NET SDK", params: {} }, { key: "", fallback: "Install Node 24", params: {} }],
		},
		{
			section: "testing",
			title: "Run the tests",
			titleI18n: { key: "missing.title.key", fallback: "Run every test", params: {} },
			content: "Run the suites before a PR.",
			commands: [],
			estimatedMinutes: 30,
		},
	],
};

function setStore(state: Partial<ReturnType<typeof useOnboardingAgentStore.getState>>) {
	act(() => useOnboardingAgentStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	useOnboardingAgentStore.setState({ phase: "idle", status: "", guide: null, error: null, ...actions });
});

describe("before a guide", () => {
	it("introduces the guide and runs the scan on the project", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		expect(screen.getByText(tr("guideEmptyTitle"))).toBeInTheDocument();
		expect(screen.getByText(tr("selectStep"))).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: tr("actions.reset") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo/shop");
	});

	it("follows a running scan and cancels it", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "scanning", status: "" });
		expect(screen.getByText(tr("actions.scanning"))).toBeInTheDocument();
		setStore({ status: "Reading README.md" });
		expect(screen.getByText("Reading README.md")).toBeInTheDocument();
		expect(screen.queryByText(tr("guideEmptyTitle"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();
	});

	it("asks for a project and runs nothing without one", () => {
		render(<OnboardingGuideView />);
		expect(screen.getByRole("alert")).toHaveTextContent(tr("errors.noProject"));
		expect(screen.getByRole("button", { name: tr("actions.runScan") })).toBeDisabled();
	});

	it("says why the scan failed", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "error", error: "no README" });
		expect(screen.getByRole("alert")).toHaveTextContent(tr("errors.failed", { error: "no README" }));
	});

	it("says a finished scan found nothing", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "complete", guide: { ...guide, steps: [], techStack: [], projectName: "" } });
		expect(screen.getByText(tr("noData"))).toBeInTheDocument();
		expect(screen.getAllByText(tr("title")).length).toBeGreaterThan(0);
	});
});

describe("a guide", () => {
	it("lists the steps and shows the one picked, in French too", async () => {
		await act(() => i18n.changeLanguage("fr"));
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "complete", guide });
		expect(screen.getByText("Shop")).toBeInTheDocument();
		expect(screen.getByText("React")).toBeInTheDocument();
		expect(screen.getByText(tr("duration", { minutes: 45 }))).toBeInTheDocument();
		expect(screen.getByText(tr("stepOfTotal", { current: 1, total: 2 }))).toBeInTheDocument();
		expect(screen.getByText("Install the .NET SDK")).toBeInTheDocument();
		expect(screen.getByText("pnpm install")).toBeInTheDocument();
		expect(screen.queryByText("You are ready to ship.")).toBeNull();

		fireEvent.click(screen.getByText("Run every test"));
		expect(screen.getByText(tr("stepOfTotal", { current: 2, total: 2 }))).toBeInTheDocument();
		expect(screen.getByText("Run the suites before a PR.")).toBeInTheDocument();
		expect(screen.queryByText(tr("overview.commands"))).toBeNull();
		// The summary closes the last step.
		expect(screen.getByText("You are ready to ship.")).toBeInTheDocument();
		await act(() => i18n.changeLanguage("en"));
	});

	it("starts again from the first step, and resets", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "complete", guide });
		fireEvent.click(screen.getByText("Run every test"));
		fireEvent.click(screen.getByRole("button", { name: tr("actions.regenerate") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo/shop");
		expect(screen.getByText(tr("stepOfTotal", { current: 1, total: 2 }))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});

	it("shows a guide without summary nor stack", () => {
		render(<OnboardingGuideView projectPath="/repo/shop" />);
		setStore({ phase: "complete", guide: { ...guide, summary: "", summaryI18n: null, techStack: [], steps: [guide.steps[1]] } });
		expect(screen.queryByText("You are ready.")).toBeNull();
		expect(screen.queryByText("React")).toBeNull();
	});
});
