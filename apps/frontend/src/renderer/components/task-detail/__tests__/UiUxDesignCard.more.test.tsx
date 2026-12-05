/** @vitest-environment jsdom */
/**
 * UiUxDesignCard, every state it can name: not installed, planned, ready,
 * withheld, set aside, failed; the project's own design system; the fonts and
 * style lines; a refused override; and the cases where there is nothing to say.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";

const api = vi.hoisted(() => ({ fetch: vi.fn(), override: vi.fn() }));

vi.mock("../../../lib/agent-tools-api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../lib/agent-tools-api")>()),
	fetchUiUxTask: api.fetch,
	setUiUxOverride: api.override,
}));

import { UiUxDesignCard } from "../UiUxDesignCard";

const task = { id: "t1", specId: "001-settings", specsPath: "/p/specs/001" } as unknown as Task;

const relevance = (over: Record<string, unknown> = {}) => ({
	verdict: "ui",
	reason: "description",
	detail: "dashboard",
	plannedFiles: [],
	uiFiles: [],
	override: "auto",
	...over,
});

function data(over: Record<string, unknown> = {}, record: Record<string, unknown> | null = {}) {
	return {
		installed: true,
		reason: null,
		record:
			record === null
				? null
				: { status: "ready", relevance: relevance(), source: "generated", masterPath: "", guide: "", reasons: [], ...record },
		forecast: null,
		design: null,
		...over,
	};
}

async function show(value: unknown, projectPath: string | null = "/p") {
	api.fetch.mockResolvedValue({ ok: true, data: value });
	const view = render(<UiUxDesignCard task={task} projectPath={projectPath ?? undefined} />);
	if (projectPath) await waitFor(() => expect(api.fetch).toHaveBeenCalled());
	return view;
}

beforeEach(() => {
	api.fetch.mockReset();
	api.override.mockReset();
});
afterEach(cleanup);

describe("UiUxDesignCard", () => {
	it("asks nothing without a project", async () => {
		const view = await show(data(), null);
		expect(api.fetch).not.toHaveBeenCalled();
		expect(view.container).toBeEmptyDOMElement();
	});

	it("stays empty when the server cannot answer", async () => {
		api.fetch.mockResolvedValue({ ok: false, error: "offline" });
		const view = render(<UiUxDesignCard task={task} projectPath="/p" />);
		await waitFor(() => expect(api.fetch).toHaveBeenCalledWith(
			{ specDir: "/p/specs/001", projectDir: "/p", specId: "001-settings" },
			expect.any(AbortSignal),
		));
		expect(view.container).toBeEmptyDOMElement();
	});

	it("stays empty when nothing has been decided yet", async () => {
		const view = await show(data({}, null));
		expect(view.container).toBeEmptyDOMElement();
	});

	it.each([
		["not installed, with the reason", data({ installed: false, reason: "pip install ui-ux-pro-max" }), "Not installed"],
		["planned from the forecast", data({ forecast: relevance({ override: undefined }) }, null), "Next build"],
		["ready", data(), "Ready"],
		["withheld", data({}, { status: "withheld" }), "Withheld"],
		["skipped by the run", data({}, { status: "skipped" }), "Set aside"],
		["failed", data({}, { status: "error" }), "Could not run"],
	])("names the state: %s", async (_label, value, state) => {
		await show(value);
		expect(await screen.findByText(state)).toBeInTheDocument();
		expect(screen.getByText("The description talks about the interface (dashboard); the plan will confirm it.")).toBeInTheDocument();
	});

	it("says nothing more about a missing install that gave no reason", async () => {
		const { container } = await show(data({ installed: false }));
		await screen.findByText("Not installed");
		expect(container.querySelectorAll("p")).toHaveLength(1);
	});

	it("warns that the project's design system was withheld, and uses it as is otherwise", async () => {
		await show(data({}, { status: "withheld", source: "project", masterPath: "design/MASTER.md" }));
		expect(await screen.findByText(/MASTER\.md was withheld/)).toBeInTheDocument();
		expect(screen.getByText("The project's own design system is used as is: design/MASTER.md")).toBeInTheDocument();
	});

	it.each([
		["the style alone", { style: "Brutalism", colors: [] }, "Style: Brutalism"],
		["the heading font for both", { heading: "Inter" }, "Fonts: Inter / Inter"],
		["both", { style: "Flat", heading: "Lora", body: "Inter" }, "Style: Flat · Fonts: Lora / Inter"],
	])("writes %s", async (_label, design, line) => {
		await show(data({ design }));
		expect(await screen.findByText(line)).toBeInTheDocument();
	});

	it("leaves the design line out when there is neither font nor style", async () => {
		const { container } = await show(data({ design: { colors: [{ role: "Card", hex: "#fff" }] } }));
		await screen.findByText("Ready");
		expect(container.querySelectorAll("p")).toHaveLength(1);
	});

	it("shows a set-aside task's way back, without its design, and says when the change is refused", async () => {
		await show(
			data(
				{ design: { style: "Flat", colors: [{ role: "Primary", hex: "#123456" }] } },
				{ masterPath: "design/MASTER.md", relevance: relevance({ verdict: "not-ui", reason: "override-skip", override: "skip" }) },
			),
		);
		expect(await screen.findByText("Set aside")).toBeInTheDocument();
		expect(screen.queryByText("#123456")).toBeNull();
		expect(screen.queryByText(/MASTER\.md/)).toBeNull();
		expect(screen.queryByText("Style: Flat")).toBeNull();
		api.override.mockResolvedValue({ ok: false, error: "read-only spec" });
		fireEvent.click(screen.getByRole("button", { name: "Decide automatically" }));
		expect(await screen.findByText("read-only spec")).toBeInTheDocument();
		expect(api.override).toHaveBeenCalledWith(
			{ specDir: "/p/specs/001", projectDir: "/p", specId: "001-settings" },
			"auto",
		);
		expect(screen.getByRole("button", { name: "Decide automatically" })).toBeEnabled();
	});

	it("falls back to a generic reason it does not know", async () => {
		await show(data({}, { relevance: relevance({ reason: "brand-new-reason" }) }));
		expect(await screen.findByText("Decided from the task's files.")).toBeInTheDocument();
	});
});
