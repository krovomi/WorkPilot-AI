/**
 * Quick add at its edges: nothing created from an empty box, a second Enter
 * while the first create runs, a list that fails half-way keeps only the
 * lines not created, an Enter that ends an IME composition, and « More
 * options » without a project.
 */

import { DndContext } from "@dnd-kit/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
	installRendererApi,
	type RendererApi,
} from "../../../__tests__/helpers/renderer-api";
import type { Task, TaskStatus } from "../../../shared/types";
import { useProjectStore } from "../../stores/project-store";
import { useTaskReadinessStore } from "../../stores/task-readiness-store";
import { useTaskStore } from "../../stores/task-store";
import { Toaster } from "../ui/toaster";
import { TooltipProvider } from "../ui/tooltip";
import { DroppableColumn, type DroppableColumnProps } from "./KanbanColumn";

function makeTask(id: string, status: TaskStatus = "backlog"): Task {
	return {
		id,
		specId: `spec-${id}`,
		projectId: "p1",
		title: `Task ${id}`,
		description: "",
		status,
		subtasks: [],
		logs: [],
		createdAt: new Date("2026-11-01T10:00:00Z"),
		updatedAt: new Date("2026-11-01T10:00:00Z"),
	} as Task;
}

function renderColumn(overrides: Partial<DroppableColumnProps> = {}) {
	const props: DroppableColumnProps = {
		status: "backlog",
		tasks: [],
		onTaskClick: vi.fn(),
		onStatusChange: vi.fn(),
		isOver: false,
		onAddClick: vi.fn(),
		...overrides,
	};
	const utils = render(
		<DndContext>
			<TooltipProvider>
				<DroppableColumn {...props} />
				<Toaster />
			</TooltipProvider>
		</DndContext>,
	);
	return { ...utils, props };
}

let api: RendererApi;
let created = 0;
// Text closed without creating is kept per project for the window's life:
// a project of its own per test keeps the tests apart.
let projectId = "p0";
let run = 0;

beforeAll(() => {
	vi.stubGlobal(
		"IntersectionObserver",
		class {
			observe = vi.fn();
			unobserve = vi.fn();
			disconnect = vi.fn();
		},
	);
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	created = 0;
	run++;
	projectId = `p${run}`;
	localStorage.clear();
	useProjectStore.setState({ selectedProjectId: projectId, activeProjectId: null });
	useTaskStore.setState({ tasks: [] });
	useTaskReadinessStore.setState({ held: [], accepted: new Set() });
	api = installRendererApi({
		createTask: vi.fn(async (_projectId: string, title: string) => {
			created++;
			return { success: true, data: { ...makeTask(`new-${created}`), title } };
		}),
	});
});

afterEach(() => {
	api.restore();
});

const box = () => screen.getByRole("textbox", { name: "Describe the new task" });

describe("quick add, edges", () => {
	it("creates nothing from blank text, nor on the Enter of an IME composition", async () => {
		renderColumn();
		await userEvent.click(screen.getByRole("button", { name: "Add a task" }));
		fireEvent.change(box(), { target: { value: "   " } });
		fireEvent.keyDown(box(), { key: "Enter" });
		fireEvent.change(box(), { target: { value: "日本" } });
		fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(api.fn("createTask")).not.toHaveBeenCalled();
		expect(box()).toHaveValue("日本");
	});

	it("does not create twice while the first create runs", async () => {
		let finish: (value: unknown) => void = () => undefined;
		api.fn("createTask").mockImplementationOnce(
			() => new Promise((resolve) => {
				finish = resolve;
			}),
		);
		renderColumn();
		await userEvent.click(screen.getByRole("button", { name: "Add a task" }));
		fireEvent.change(box(), { target: { value: "Once" } });
		fireEvent.keyDown(box(), { key: "Enter" });
		fireEvent.keyDown(box(), { key: "Enter" });
		expect(api.fn("createTask")).toHaveBeenCalledTimes(1);
		finish({ success: true, data: { ...makeTask("new-1"), title: "Once" } });
		await waitFor(() => expect(box()).toHaveValue(""));
	});

	it("keeps only the lines not created when a list fails half-way", async () => {
		api.fn("createTask")
			.mockResolvedValueOnce({ success: true, data: { ...makeTask("n1"), title: "One" } })
			.mockResolvedValueOnce({ success: false, error: "disk full" });
		renderColumn();
		await userEvent.click(screen.getByRole("button", { name: "Add a task" }));
		box().focus();
		await userEvent.paste("- One\n- Two\n- Three");
		await userEvent.click(screen.getByRole("button", { name: "Create 3 tasks" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("The task could not be created");
		expect(api.fn("createTask")).toHaveBeenCalledTimes(2);
		expect(box()).toHaveValue("Two\nThree");
	});

	it("keeps the whole text when one card fails", async () => {
		api.fn("createTask").mockResolvedValueOnce({ success: false, error: "disk full" });
		renderColumn();
		await userEvent.click(screen.getByRole("button", { name: "Add a task" }));
		fireEvent.change(box(), { target: { value: "Title\nIts description" } });
		fireEvent.keyDown(box(), { key: "Enter" });
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(box()).toHaveValue("Title\nIts description");
	});

	it("does nothing from « More options » or Enter without a project", async () => {
		renderColumn();
		await userEvent.click(screen.getByRole("button", { name: "Add a task" }));
		fireEvent.change(box(), { target: { value: "Orphan" } });
		useProjectStore.setState({ selectedProjectId: null, activeProjectId: null });
		await waitFor(() => expect(screen.getByRole("button", { name: "More options…" })).toBeInTheDocument());
		fireEvent.keyDown(box(), { key: "Enter" });
		await userEvent.click(screen.getByRole("button", { name: "More options…" }));
		expect(api.fn("createTask")).not.toHaveBeenCalled();
		expect(box()).toHaveValue("Orphan");
	});
});
