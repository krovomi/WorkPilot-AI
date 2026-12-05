/**
 * Starting, refreshing and stopping an ideation run: the page's model and
 * thinking level fill what the view left empty, the agent manager gets the
 * project's folder, and the view hears the first progress, an unknown
 * project, or the stop.
 */

import type { BrowserWindow } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";
import type { IdeationConfig, Project } from "../../../../shared/types";
import type { AgentManager } from "../../../agent";

const state = vi.hoisted(() => ({
	projects: new Map<string, unknown>(),
	featureSettings: { model: "sonnet", thinkingLevel: "medium" } as {
		model?: string;
		thinkingLevel?: string;
	},
}));

vi.mock("../../../services/page-llm-config", () => ({
	getPageFeatureSettings: (page: string) => {
		expect(page).toBe("ideation");
		return state.featureSettings;
	},
}));
vi.mock("../../server-feature-files", () => ({
	featureProject: (id: unknown) => state.projects.get(id as string),
}));

import {
	refreshIdeationSession,
	startIdeationGeneration,
	stopIdeationGeneration,
} from "../generation-handlers";

const EVENT = {} as never;

function fakeWindow() {
	const send = vi.fn();
	const window = {
		isDestroyed: () => false,
		webContents: { isDestroyed: () => false, send },
	} as unknown as BrowserWindow;
	return { window, send };
}

function fakeAgentManager(stopped = true) {
	const manager = {
		startIdeationGeneration: vi.fn(),
		stopIdeation: vi.fn(() => stopped),
	};
	return { manager, agent: manager as unknown as AgentManager };
}

const CONFIG: IdeationConfig = {
	enabledTypes: ["code_quality"],
	includeRoadmapContext: true,
	includeKanbanContext: false,
	maxIdeasPerType: 4,
};

beforeEach(() => {
	state.projects = new Map([["p-1", { id: "p-1", path: "/work/shop" } as Project]]);
	state.featureSettings = { model: "sonnet", thinkingLevel: "medium" };
});

describe("starting a generation", () => {
	it("uses the page's model and thinking level when the view sends none", () => {
		const { window, send } = fakeWindow();
		const { manager, agent } = fakeAgentManager();
		startIdeationGeneration(EVENT, "p-1", CONFIG, agent, window);

		expect(manager.startIdeationGeneration).toHaveBeenCalledWith(
			"p-1",
			"/work/shop",
			{ ...CONFIG, model: "sonnet", thinkingLevel: "medium" },
			false,
		);
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.IDEATION_PROGRESS, "p-1", {
			phase: "analyzing",
			progress: 10,
			message: "Analyzing project structure...",
		});
	});

	it("keeps the view's own choice", () => {
		const { manager, agent } = fakeAgentManager();
		startIdeationGeneration(
			EVENT,
			"p-1",
			{ ...CONFIG, model: "opus", thinkingLevel: "high" },
			agent,
			null,
		);
		expect(manager.startIdeationGeneration.mock.calls[0][2]).toMatchObject({
			model: "opus",
			thinkingLevel: "high",
		});
	});

	it("tells the view when the project is unknown, and starts nothing", () => {
		const { window, send } = fakeWindow();
		const { manager, agent } = fakeAgentManager();
		startIdeationGeneration(EVENT, "nope", CONFIG, agent, window);
		expect(manager.startIdeationGeneration).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.IDEATION_ERROR, "nope", "Project not found");
	});
});

describe("refreshing a session", () => {
	it("regenerates with the refresh flag", () => {
		const { window, send } = fakeWindow();
		const { manager, agent } = fakeAgentManager();
		state.featureSettings = {};
		refreshIdeationSession(EVENT, "p-1", { ...CONFIG, model: "haiku" }, agent, window);

		expect(manager.startIdeationGeneration).toHaveBeenCalledWith(
			"p-1",
			"/work/shop",
			{ ...CONFIG, model: "haiku", thinkingLevel: undefined },
			true,
		);
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.IDEATION_PROGRESS, "p-1", {
			phase: "analyzing",
			progress: 10,
			message: "Refreshing ideation...",
		});
	});

	it("keeps the view's thinking level and tells it when the project is unknown", () => {
		const { manager, agent } = fakeAgentManager();
		refreshIdeationSession(EVENT, "p-1", { ...CONFIG, thinkingLevel: "low" }, agent, null);
		expect(manager.startIdeationGeneration.mock.calls[0][2]).toMatchObject({
			model: "sonnet",
			thinkingLevel: "low",
		});

		const { window, send } = fakeWindow();
		manager.startIdeationGeneration.mockClear();
		refreshIdeationSession(EVENT, "nope", CONFIG, agent, window);
		expect(manager.startIdeationGeneration).not.toHaveBeenCalled();
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.IDEATION_ERROR, "nope", "Project not found");
	});
});

describe("stopping a generation", () => {
	it("tells the view only when a run was stopped", async () => {
		const { window, send } = fakeWindow();
		const running = fakeAgentManager(true);
		expect(await stopIdeationGeneration(EVENT, "p-1", running.agent, window)).toEqual({
			success: true,
		});
		expect(running.manager.stopIdeation).toHaveBeenCalledWith("p-1");
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.IDEATION_STOPPED, "p-1");

		send.mockClear();
		const idle = fakeAgentManager(false);
		expect(await stopIdeationGeneration(EVENT, "p-1", idle.agent, window)).toEqual({
			success: false,
		});
		expect(send).not.toHaveBeenCalled();
	});
});
