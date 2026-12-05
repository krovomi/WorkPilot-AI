/**
 * The Live Companion page at its edges: a companion active with no project
 * named, a task notice closed, and no task offered while no project is open.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	CompanionState,
	LiveSuggestion,
	TakeoverProposal,
} from "../../../../shared/types/live-companion";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}|${JSON.stringify(options)}` : key,
		i18n: { language: "fr" },
	}),
}));

const createTask = vi.fn();
vi.mock("../../../stores/task-store", () => ({
	createTask: (...args: unknown[]) => createTask(...args),
}));

const shop = { id: "p1", path: "/work/shop", name: "shop" };
let project: typeof shop | undefined = shop;
vi.mock("../../../stores/project-store", () => ({
	useProjectStore: Object.assign(
		(select: (s: unknown) => unknown) => select({ getActiveProject: () => project }),
		{ getState: () => ({ getActiveProject: () => project }) },
	),
}));

import { useLiveCompanionStore } from "../../../stores/live-companion-store";
import { LiveCompanionDashboard } from "../LiveCompanionDashboard";

const IDLE: CompanionState = {
	active: false,
	watching_project: "",
	files_watched: 0,
	changes_detected: 0,
	suggestions_generated: 0,
	suggestions_accepted: 0,
	takeovers_proposed: 0,
	takeovers_accepted: 0,
	started_at: "",
	last_change_at: "",
	analyzing: false,
	last_error: null,
};

const SUGGESTION: LiveSuggestion = {
	suggestion_id: "sug-1",
	suggestion_type: "bug_detection",
	priority: "high",
	title: "Null check missing",
	description: "order.customer may be null.",
	file_path: "src/Orders/OrderService.cs",
	line_start: 12,
	line_end: 14,
	code_fix: "if (order.Customer is null) return;",
	related_files: ["src/Orders/IOrderService.cs"],
	confidence: 0.82,
	created_at: "2026-11-14T10:00:00Z",
	status: "active",
	project_dir: "/work/shop",
};

const PROPOSAL: TakeoverProposal = {
	proposal_id: "tkv-1",
	file_path: "lib/cart.dart",
	reason: "inactivity",
	description: "",
	inactivity_seconds: 185,
	complexity_score: 0,
	status: "proposed",
	ai_plan: "",
	ai_result_summary: "",
	created_at: "2026-11-14T10:00:00Z",
	change_count: 5,
	project_dir: "/work/shop",
};

let state: CompanionState;
const api = {
	liveCompanionGetState: vi.fn(async () => ({ success: true, data: state })),
	liveCompanionGetConfig: vi.fn(async () => ({ success: false })),
	liveCompanionGetSuggestions: vi.fn(async () => ({ success: true, data: [SUGGESTION] })),
	liveCompanionGetTakeovers: vi.fn(async () => ({ success: true, data: [PROPOSAL] })),
	liveCompanionApplySuggestion: vi.fn(async () => ({ success: true })),
	liveCompanionAcceptTakeover: vi.fn(async () => ({ success: true })),
	liveCompanionStart: vi.fn(async () => ({ success: true })),
};

beforeEach(() => {
	vi.clearAllMocks();
	state = { ...IDLE };
	project = shop;
	useLiveCompanionStore.getState().reset();
	(window as unknown as { electronAPI: unknown }).electronAPI = api;
});

describe("LiveCompanionDashboard, edges", () => {
	it("offers to watch the open project when the companion names none", async () => {
		state = { ...IDLE, active: true, watching_project: "" };
		render(<LiveCompanionDashboard />);
		expect(await screen.findByText("liveCompanion:actions.watchThis")).toBeTruthy();
	});

	it("closes the task notice", async () => {
		createTask.mockResolvedValue({ id: "t1" });
		render(<LiveCompanionDashboard />);
		await userEvent.click(await screen.findByText("liveCompanion:actions.createTask"));
		await screen.findByText("liveCompanion:task.created");
		await userEvent.click(screen.getByRole("button", { name: "common:buttons.close" }));
		expect(screen.queryByText("liveCompanion:task.created")).toBeNull();
	});

	it("offers no task without an open project", async () => {
		project = undefined;
		render(<LiveCompanionDashboard />);
		const create = await screen.findByText("liveCompanion:actions.createTask");
		expect(create.closest("button")).toBeDisabled();
		expect(screen.getByText("liveCompanion:takeover.accept").closest("button")).toBeDisabled();
		expect(createTask).not.toHaveBeenCalled();
	});
});
