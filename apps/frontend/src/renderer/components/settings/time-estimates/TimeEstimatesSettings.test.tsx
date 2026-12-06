/**
 * @vitest-environment jsdom
 */
/**
 * Settings › Temps estimés: where each range comes from, the team's scale
 * (typed, refined with the person's model, reset), the AI-help factor, the
 * review and the working day, and the declaration switch (the project's on
 * this computer, the organization's on a server project).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Project, ProjectSettings, Task } from "../../../../shared/types";
import { forgetDeclaredTimeAnswer } from "../../../hooks/useDeclareTimeAllowed";
import { useProjectStore } from "../../../stores/project-store";
import { useTaskStore } from "../../../stores/task-store";
import { hoursOf } from "./ScaleEditor";
import { TimeEstimatesSettings } from "./TimeEstimatesSettings";

const refineTimeScale = vi.fn();
const getUsageNotice = vi.fn();
let saved: ProjectSettings = {} as ProjectSettings;

const LOCAL = { id: "p", name: "p", path: "/p", autoBuildPath: "", settings: {} } as unknown as Project;
const REMOTE = { ...LOCAL, id: "s", remote: { repoUrl: "x", defaultBranch: "main" } } as unknown as Project;

function done(id: string, metadata: Record<string, unknown>, projectId = "p"): Task {
	return { id, projectId, status: "done", statusHistory: [], metadata: { smartEstimate: { complexityScore: 3 }, ...metadata } } as unknown as Task;
}

function Harness({ project, initial = {} }: { project: Project; initial?: Partial<ProjectSettings> }) {
	const [settings, setSettings] = useState({ ...initial } as ProjectSettings);
	saved = settings;
	return <TimeEstimatesSettings project={project} settings={settings} setSettings={setSettings} />;
}

beforeEach(() => {
	forgetDeclaredTimeAnswer();
	refineTimeScale.mockReset();
	getUsageNotice.mockReset().mockResolvedValue({ ok: true, data: { declared_time: false } });
	(globalThis as { electronAPI?: unknown }).electronAPI = { refineTimeScale, serverUsage: { getUsageNotice } };
	useProjectStore.setState({ projects: [LOCAL, REMOTE] });
	useTaskStore.setState({ tasks: [] });
});

afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
});

describe("TimeEstimatesSettings", () => {
	it("says where each range comes from today", () => {
		useTaskStore.setState({
			tasks: [
				...Array.from({ length: 5 }, (_, i) => done(`j${i}`, { jiraTimeSpentSeconds: 7200 })),
				done("m", { declaredTime: { mode: "mix", bracket: "1-2h" } }),
				done("other", { jiraTimeSpentSeconds: 3600 }, "elsewhere"),
			],
		});
		render(<Harness project={LOCAL} />);
		const sources = screen.getByTestId("time-sources");
		expect(sources).toHaveTextContent("starting values (0 task measured of the 5 needed)");
		expect(sources).toHaveTextContent("time logged on 5 Jira issues or declared");
		expect(sources).toHaveTextContent("AI-help factor applied to the scale (1 declared times of the 5 needed");
	});

	it("names the team's scale once it changed, and the declared times once there are enough", () => {
		useTaskStore.setState({
			tasks: Array.from({ length: 5 }, (_, i) => done(`d${i}`, { declaredTime: { mode: "mix", bracket: "2-4h" } })),
		});
		render(<Harness project={LOCAL} initial={{ timeEstimates: { manualScale: { "1": [2, 3] } } }} />);
		const sources = screen.getByTestId("time-sources");
		expect(sources).toHaveTextContent("your team's scale (0 Jira or declared times");
		expect(sources).toHaveTextContent("time declared on 5 tasks");
	});

	it("edits the scale row by row and goes back to the starting values", () => {
		render(<Harness project={LOCAL} />);
		expect(screen.queryByRole("button", { name: /Back to the starting values/ })).toBeNull();
		const high = screen.getByLabelText("Highest hours for 5 points");
		fireEvent.change(high, { target: { value: "15,5" } });
		expect(saved.timeEstimates?.manualScale?.["5"]).toEqual([6, 15.5]);
		fireEvent.change(screen.getByLabelText("Lowest hours for 1 point"), { target: { value: "abc" } });
		expect(screen.getByLabelText("Lowest hours for 1 point")).toHaveAttribute("aria-invalid", "true");
		expect(saved.timeEstimates?.manualScale?.["1"]).toBeUndefined();
		fireEvent.click(screen.getByRole("button", { name: /Back to the starting values/ }));
		expect(saved.timeEstimates?.manualScale).toBeUndefined();
		expect(screen.getByLabelText("Highest hours for 5 points")).toHaveValue("12");
	});

	it("refines the scale with the person's model and applies it on request", async () => {
		const scale = [
			[1, 3],
			[2, 5],
			[4, 8],
			[7, 14],
			[12, 26],
			[20, 45],
		];
		refineTimeScale.mockResolvedValue({ success: true, data: { scale, summary: "Mostly front-end cards.", cards: 12 } });
		render(<Harness project={LOCAL} />);
		fireEvent.click(screen.getByRole("button", { name: /Refine with AI/ }));
		expect(refineTimeScale).toHaveBeenCalledWith({ projectId: "p", scale: expect.any(Array) });
		const proposal = await screen.findByTestId("scale-proposal");
		expect(proposal).toHaveTextContent("Proposal drawn from 12 cards");
		expect(proposal).toHaveTextContent("1 pt: 1–3 h");
		expect(proposal).toHaveTextContent("Mostly front-end cards.");
		fireEvent.click(screen.getByRole("button", { name: "Apply to the scale" }));
		expect(saved.timeEstimates?.manualScale?.["13"]).toEqual([20, 45]);
		expect(screen.queryByTestId("scale-proposal")).toBeNull();

		refineTimeScale.mockResolvedValue({ success: true, data: { scale, summary: "", cards: 1 } });
		fireEvent.click(screen.getByRole("button", { name: /Refine with AI/ }));
		await screen.findByTestId("scale-proposal");
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByTestId("scale-proposal")).toBeNull();
	});

	it("says why no scale came back", async () => {
		refineTimeScale.mockResolvedValueOnce({ success: false, error: "no_cards" });
		render(<Harness project={LOCAL} />);
		fireEvent.click(screen.getByRole("button", { name: /Refine with AI/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("No card has points yet");
		refineTimeScale.mockResolvedValueOnce({ success: false, error: "Invalid scale" });
		fireEvent.click(screen.getByRole("button", { name: /Refine with AI/ }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The model gave no usable scale"));
		refineTimeScale.mockResolvedValueOnce({ success: false });
		fireEvent.click(screen.getByRole("button", { name: /Refine with AI/ }));
		await waitFor(() => expect(refineTimeScale).toHaveBeenCalledTimes(3));
		expect(screen.getByRole("alert")).toHaveTextContent("The model gave no usable scale");
	});

	it("sets the AI-help factor in percent, the review and the working day", () => {
		render(<Harness project={LOCAL} />);
		fireEvent.change(screen.getByLabelText("At best (% of the time without AI)"), { target: { value: "40" } });
		expect(saved.timeEstimates?.mixFactor).toEqual([0.4, 1]);
		fireEvent.change(screen.getByLabelText("At worst (% of the time without AI)"), { target: { value: "30" } });
		expect(saved.timeEstimates?.mixFactor).toEqual([0.3, 0.3]);
		const tooHigh = screen.getByLabelText("At worst (% of the time without AI)");
		fireEvent.change(tooHigh, { target: { value: "900" } });
		expect(tooHigh).toHaveAttribute("aria-invalid", "true");
		fireEvent.blur(tooHigh);
		expect(tooHigh).toHaveValue("30");
		fireEvent.change(screen.getByLabelText("Review, at least (min)"), { target: { value: "45" } });
		expect(saved.timeEstimates?.reviewMinutes).toEqual([45, 45]);
		fireEvent.change(screen.getByLabelText("Review, at most (min)"), { target: { value: "20" } });
		expect(saved.timeEstimates?.reviewMinutes).toEqual([20, 20]);
		fireEvent.change(screen.getByLabelText("Hours per day"), { target: { value: "8" } });
		expect(saved.timeEstimates?.hoursPerDay).toBe(8);
		fireEvent.change(screen.getByLabelText("Hours per day"), { target: { value: "" } });
		expect(saved.timeEstimates?.hoursPerDay).toBe(8);
	});

	it("turns the ranges and the declaration on and off on this computer", () => {
		render(<Harness project={LOCAL} />);
		fireEvent.click(screen.getByLabelText("Show time ranges"));
		expect(saved.timeEstimates?.enabled).toBe(false);
		const declare = screen.getByLabelText("Let people declare the time spent on a finished task");
		expect(declare).not.toBeChecked();
		fireEvent.click(declare);
		expect(saved.timeEstimates?.declareTime).toBe(true);
		expect(screen.getByText(/never in exact minutes/)).toBeInTheDocument();
	});

	it("leaves the declaration to the organization on a server project", async () => {
		render(<Harness project={REMOTE} />);
		expect(screen.queryByLabelText("Let people declare the time spent on a finished task")).toBeNull();
		expect(screen.getByTestId("declare-server")).toHaveTextContent("only the organization's administrators");
		cleanup();
		forgetDeclaredTimeAnswer();
		getUsageNotice.mockResolvedValue({ ok: true, data: { declared_time: true } });
		render(<Harness project={REMOTE} />);
		await waitFor(() => expect(screen.getByTestId("declare-server")).toHaveTextContent("Turned on by your organization"));
	});
});

describe("hoursOf", () => {
	it("reads hours with a comma or a dot, within the settings' bounds", () => {
		expect(hoursOf("1,5")).toBe(1.5);
		expect(hoursOf(" 2 ")).toBe(2);
		expect(hoursOf("")).toBeUndefined();
		expect(hoursOf("0.05")).toBeUndefined();
		expect(hoursOf("2001")).toBeUndefined();
	});
});
