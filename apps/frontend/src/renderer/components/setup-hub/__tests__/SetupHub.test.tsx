/**
 * The setup center: what is configured out of what is left, each row opening
 * its settings section, a guided tour of what is left, and the project rows
 * held back until a project is open. Provider status comes from the same
 * helper as the AI accounts screen.
 */
import type { ProjectEnvConfig } from "@shared/types/project";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useProjectEnvStore } from "../../../stores/project-env-store";
import { useProjectStore } from "../../../stores/project-store";
import { SetupHub } from "../SetupHub";

const providers = vi.hoisted(() => ({ getStaticProviders: vi.fn() }));
vi.mock("../../../../shared/utils/providers", () => providers);
const tour = vi.hoisted(() => ({ startGuidedTour: vi.fn() }));
vi.mock("../../guided-tour/guided-tour-store", () => tour);

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`setupHub:${key}`, options);

const ALL_SET = {
	githubEnabled: true,
	githubToken: "ghp-test-0000",
	gitlabEnabled: true,
	gitlabToken: "glpat-test-0000",
	azureDevOpsEnabled: true,
	azureDevOpsPat: "pat-test-0000",
	jiraEnabled: true,
	jiraApiToken: "jira-test-0000",
	linearEnabled: true,
	linearApiKey: "lin-test-0000",
	cicdProvider: "github-actions",
	slackNotificationsEnabled: true,
	slackWebhookUrl: "https://hooks.example.test/slack",
} as unknown as ProjectEnvConfig;

function setProject(projectId: string | null, envConfig: ProjectEnvConfig | null) {
	act(() => {
		useProjectStore.setState({ activeProjectId: projectId, selectedProjectId: null });
		useProjectEnvStore.setState({ envConfig });
	});
}

async function renderHub(props: Partial<Parameters<typeof SetupHub>[0]> = {}) {
	const onOpenChange = vi.fn();
	const onOpenSettingsSection = vi.fn();
	const view = render(
		<SetupHub open onOpenChange={onOpenChange} onOpenSettingsSection={onOpenSettingsSection} {...props} />,
	);
	await act(async () => undefined);
	return { ...view, onOpenChange, onOpenSettingsSection };
}

const row = (label: string) => screen.getByRole("heading", { name: label }).closest(".p-4") as HTMLElement;

beforeEach(async () => {
	await i18n.changeLanguage("en");
	providers.getStaticProviders.mockReset().mockResolvedValue({ status: { anthropic: true, openai: false } });
	tour.startGuidedTour.mockReset();
	setProject("p1", null);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("SetupHub", () => {
	it("counts what is configured and opens a row's settings section", async () => {
		const { onOpenChange, onOpenSettingsSection } = await renderHub();
		expect(screen.getByText(tr("progress", { completed: 1, total: 8 }))).toBeInTheDocument();
		expect(screen.getByText("13%")).toBeInTheDocument();
		expect(within(row(tr("items.providers.label"))).getByText(tr("providersCount", { configured: 1, total: 2 }))).toBeInTheDocument();
		expect(within(row(tr("items.providers.label"))).getByText(tr("state.done"))).toBeInTheDocument();

		fireEvent.click(within(row(tr("items.providers.label"))).getByRole("button", { name: tr("actions.edit") }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(onOpenSettingsSection).toHaveBeenCalledWith({ kind: "app", section: "accounts" });

		fireEvent.click(within(row(tr("items.jira.label"))).getByRole("button", { name: tr("actions.configure") }));
		expect(onOpenSettingsSection).toHaveBeenLastCalledWith({ kind: "project", section: "jira" });
	});

	it("starts the guided tour of what is left once the hub has closed", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { onOpenChange } = await renderHub();
		fireEvent.click(screen.getByRole("button", { name: tr("guideMe") }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(tour.startGuidedTour).not.toHaveBeenCalled();
		act(() => {
			vi.advanceTimersByTime(50);
		});
		const steps = tour.startGuidedTour.mock.calls[0][0] as { section: { section: string } }[];
		expect(steps.length).toBeGreaterThan(0);
		// The providers are configured: the tour starts on what is left.
		expect(steps.some((s) => s.section.section === "accounts")).toBe(false);
		expect(steps[0].section).toEqual({ kind: "project", section: "github" });
	});

	it("holds the project rows back, and leaves them out of the count, without a project", async () => {
		setProject(null, null);
		providers.getStaticProviders.mockResolvedValue({ status: { anthropic: false } });
		await renderHub();
		expect(screen.getByText(tr("noProject.title"))).toBeInTheDocument();
		expect(screen.queryByRole("heading", { name: tr("items.github.label") })).toBeNull();
		expect(screen.getByText(tr("progress", { completed: 0, total: 1 }))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("guideMe") })).toBeInTheDocument();
	});

	it("does not celebrate without a project, even with every provider set", async () => {
		setProject(null, null);
		await renderHub();
		expect(screen.getByText("100%")).toBeInTheDocument();
		expect(screen.queryByText(tr("allDone.title"))).toBeNull();
		expect(screen.queryByRole("button", { name: tr("guideMe") })).toBeNull();
	});

	it("celebrates once everything of the project is configured, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		act(() => {
			useProjectStore.setState({ activeProjectId: null, selectedProjectId: "p1" });
			useProjectEnvStore.setState({ envConfig: ALL_SET });
		});
		await renderHub();
		expect(screen.getByText(tr("allDone.title"))).toBeInTheDocument();
		expect(screen.getByText(tr("progress", { completed: 8, total: 8 }))).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: tr("guideMe") })).toBeNull();
		expect(tr("allDone.title")).not.toBe(i18n.t("setupHub:allDone.title", { lng: "en" }));
	});

	it("counts no provider when their status cannot be read", async () => {
		providers.getStaticProviders.mockRejectedValue(new Error("keyring locked"));
		await renderHub();
		expect(screen.getByText(tr("progress", { completed: 0, total: 8 }))).toBeInTheDocument();
		expect(within(row(tr("items.providers.label"))).getByText(tr("state.todo"))).toBeInTheDocument();
	});

	it("ignores a provider status, or its failure, that arrives after the hub closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (error: unknown) => void = () => undefined;
		providers.getStaticProviders
			.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
			.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
		const first = render(<SetupHub open onOpenChange={vi.fn()} onOpenSettingsSection={vi.fn()} />);
		first.unmount();
		const second = render(<SetupHub open onOpenChange={vi.fn()} onOpenSettingsSection={vi.fn()} />);
		second.unmount();
		await act(async () => {
			answer({ status: { anthropic: true } });
			fail(new Error("late"));
		});
		expect(providers.getStaticProviders).toHaveBeenCalledTimes(2);
		expect(screen.queryByText(tr("title"))).toBeNull();
	});
});
