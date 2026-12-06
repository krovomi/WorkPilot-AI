/**
 * @vitest-environment jsdom
 */
/**
 * « Temps passé »: only on a finished card, only where declaration is on (the
 * project's setting, or the organization's on a server project); a bracket
 * and a mode, saved without any author, changed or taken back.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../shared/i18n";
import type { Project, Task } from "../../../shared/types";
import {
	forgetDeclaredTimeAnswer,
	organizationAllowsDeclaredTime,
	useDeclareTimeAllowed,
} from "../../hooks/useDeclareTimeAllowed";
import { useProjectStore } from "../../stores/project-store";
import { useTaskStore } from "../../stores/task-store";
import { DeclaredTimeControl } from "./DeclaredTimeControl";

const updateTask = vi.fn();
const getUsageNotice = vi.fn();

function project(id: string, extra: Partial<Project> = {}): Project {
	return { id, name: id, path: `/p/${id}`, autoBuildPath: "", settings: {}, ...extra } as Project;
}

function task(extra: Partial<Task> = {}): Task {
	return {
		id: "t1",
		specId: "t1",
		projectId: "local",
		title: "Fix the login",
		description: "",
		status: "done",
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		metadata: {},
		...extra,
	} as Task;
}

beforeEach(() => {
	forgetDeclaredTimeAnswer();
	updateTask.mockReset().mockResolvedValue({ success: true });
	getUsageNotice.mockReset().mockResolvedValue({ ok: true, data: { declared_time: true } });
	(globalThis as { electronAPI?: unknown }).electronAPI = { updateTask, serverUsage: { getUsageNotice } };
	useProjectStore.setState({
		projects: [
			project("local", { settings: { timeEstimates: { declareTime: true } } as Project["settings"] }),
			project("off"),
			project("remote", { remote: { repoUrl: "x", defaultBranch: "main" } as Project["remote"] }),
		],
	});
	useTaskStore.setState({ tasks: [task()] });
});

afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
});

describe("DeclaredTimeControl", () => {
	it("declares a bracket with an AI's help, without any author", async () => {
		render(<DeclaredTimeControl task={task()} />);
		fireEvent.click(screen.getByRole("button", { name: /Declare the time spent/ }));
		expect(screen.getByText(/without your name/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /with an AI's help/ })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "1–2 h" }));
		await waitFor(() =>
			expect(updateTask).toHaveBeenCalledWith("t1", { metadata: { declaredTime: { mode: "mix", bracket: "1-2h" } } }),
		);
		await waitFor(() => expect(screen.queryByTestId("declare-time-form")).toBeNull());
		expect(JSON.stringify(updateTask.mock.calls)).not.toMatch(/author|user|by/i);
	});

	it("shows what was declared, changes it to without AI, and takes it back", async () => {
		const declared = task({ metadata: { declaredTime: { mode: "mix", bracket: "2-4h" } } });
		render(<DeclaredTimeControl task={declared} />);
		expect(screen.getByTestId("declared-time")).toHaveTextContent("Time declared: 2–4 h, with an AI's help");
		fireEvent.click(screen.getByRole("button", { name: "Change" }));
		expect(screen.getByRole("button", { name: /2–4 h/ })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: /without AI/ }));
		expect(screen.getByRole("button", { name: /2–4 h/ })).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.click(screen.getByRole("button", { name: "Change" }));
		fireEvent.click(screen.getByRole("button", { name: /without AI/ }));
		fireEvent.click(screen.getByRole("button", { name: "over 5 days" }));
		await waitFor(() =>
			expect(updateTask).toHaveBeenLastCalledWith("t1", { metadata: { declaredTime: { mode: "manual", bracket: "gt5d" } } }),
		);
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(updateTask).toHaveBeenLastCalledWith("t1", { metadata: { declaredTime: undefined } }));
	});

	it("says when the time could not be saved", async () => {
		updateTask.mockResolvedValueOnce({ success: false, error: "Disk full" }).mockResolvedValueOnce({ success: false });
		render(<DeclaredTimeControl task={task()} />);
		fireEvent.click(screen.getByRole("button", { name: /Declare the time spent/ }));
		fireEvent.click(screen.getByRole("button", { name: "under 30 min" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
		cleanup();
		render(<DeclaredTimeControl task={task({ metadata: { declaredTime: { mode: "manual", bracket: "1-2d" } } })} />);
		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("The time could not be saved.");
	});

	it("shows nothing on a card not finished, or where declaration is off", () => {
		const { container, rerender } = render(<DeclaredTimeControl task={task({ status: "in_progress" })} />);
		expect(container).toBeEmptyDOMElement();
		rerender(<DeclaredTimeControl task={task({ projectId: "off" })} />);
		expect(container).toBeEmptyDOMElement();
		rerender(<DeclaredTimeControl task={task({ projectId: "gone" })} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("follows the organization on a server project", async () => {
		render(<DeclaredTimeControl task={task({ projectId: "remote" })} />);
		expect(await screen.findByRole("button", { name: /Declare the time spent/ })).toBeInTheDocument();
		expect(getUsageNotice).toHaveBeenCalledOnce();
	});
});

describe("useDeclareTimeAllowed", () => {
	it("asks the organization once in a while, and says no when it cannot tell", async () => {
		expect(await organizationAllowsDeclaredTime(0)).toBe(true);
		expect(await organizationAllowsDeclaredTime(1000)).toBe(true);
		expect(getUsageNotice).toHaveBeenCalledOnce();
		getUsageNotice.mockResolvedValueOnce({ ok: false, error: "down" });
		expect(await organizationAllowsDeclaredTime(10 * 60 * 1000)).toBe(false);
		getUsageNotice.mockRejectedValueOnce(new Error("gone"));
		expect(await organizationAllowsDeclaredTime(20 * 60 * 1000)).toBe(false);
		(globalThis as { electronAPI?: unknown }).electronAPI = {};
		expect(await organizationAllowsDeclaredTime(30 * 60 * 1000)).toBe(false);
	});

	it("drops an answer that arrives after the view closed", async () => {
		let reply: (value: unknown) => void = () => undefined;
		getUsageNotice.mockReturnValue(new Promise((resolve) => (reply = resolve)));
		const { result, unmount } = renderHook(() => useDeclareTimeAllowed("remote"));
		expect(result.current).toBe(false);
		unmount();
		await act(async () => reply({ ok: true, data: { declared_time: true } }));
		expect(result.current).toBe(false);
	});
});
