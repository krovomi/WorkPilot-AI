/** @vitest-environment jsdom */
/**
 * Syncing a worktree from another branch: what the dialog says when the
 * branches cannot be listed, what each sync answer shows, and how closing the
 * dialog forgets the last attempt. The app's Select is stubbed (Radix needs
 * layout jsdom lacks); the source-branch picking itself is covered with the
 * real Select in SyncFromBranchDialog.test.tsx.
 */
import "@testing-library/jest-dom/vitest";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type { Task } from "../../../../../shared/types";
import { pick, selects } from "../../../settings/__tests__/select-stub";
import { SyncFromBranchDialog } from "../SyncFromBranchDialog";

vi.mock("../../../ui/select", () => import("../../../settings/__tests__/select-stub"));

const api = {
	getGitBranches: vi.fn(),
	syncWorktreeFromBranch: vi.fn(),
};
const task = { id: "task-1", title: "One-page checkout" } as unknown as Task;
const original = window.electronAPI;

beforeEach(() => {
	api.getGitBranches.mockReset();
	api.syncWorktreeFromBranch.mockReset();
	(window as unknown as { electronAPI: typeof api }).electronAPI = api;
});
afterEach(() => {
	cleanup();
	window.electronAPI = original;
});

function show(props: { open?: boolean; projectPath?: string } = {}) {
	const onOpenChange = vi.fn();
	const view = (next: { open?: boolean; projectPath?: string }) => (
		<SyncFromBranchDialog
			open={next.open ?? true}
			task={task}
			projectPath={next.projectPath ?? "/repos/demo"}
			onOpenChange={onOpenChange}
		/>
	);
	const { rerender } = render(view(props));
	return {
		onOpenChange,
		rerender: (next: { open?: boolean; projectPath?: string }) =>
			rerender(view(next)),
	};
}

const branchSelect = () => selects(document.body)[0];
const syncButton = () => screen.getByRole("button", { name: /^(Merge|Rebase)$/ });

async function pickBranch(branch: string) {
	await screen.findByRole("button", { name: branch });
	act(() => pick(branchSelect(), branch));
}

describe("SyncFromBranchDialog: listing the branches", () => {
	it("says the project folder is missing without asking for branches", () => {
		show({ projectPath: "" });
		expect(screen.getByText("The project folder is not available.")).toBeInTheDocument();
		expect(api.getGitBranches).not.toHaveBeenCalled();
	});

	it.each([
		["the refusal's own error", { success: false, error: "not a git repository" }, "not a git repository"],
		["a generic error for a bare refusal", { success: false }, "The branches could not be loaded."],
		["that there is no branch", { success: true, data: [] }, "No branches found in this repository."],
		["that there is no branch when no list came", { success: true }, "No branches found in this repository."],
	])("shows %s", async (_name, answer, message) => {
		api.getGitBranches.mockResolvedValue(answer);
		show();
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(api.getGitBranches).toHaveBeenCalledWith("/repos/demo");
		expect(branchSelect()).toBeEnabled();
	});

	it.each([
		["the thrown error's message", new Error("git crashed"), "git crashed"],
		["a generic error for anything else thrown", "odd", "The branches could not be loaded."],
	])("shows %s", async (_name, thrown, message) => {
		api.getGitBranches.mockRejectedValue(thrown);
		show();
		expect(await screen.findByText(message)).toBeInTheDocument();
	});

	it("keeps the select disabled while the branches load", async () => {
		let answer: ((value: unknown) => void) | undefined;
		api.getGitBranches.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		show();
		expect(branchSelect()).toBeDisabled();
		expect(screen.getByText("Loading branches...")).toBeInTheDocument();
		await act(async () => answer?.({ success: true, data: ["main"] }));
		expect(branchSelect()).toBeEnabled();
		expect(screen.getByText("Select a branch...")).toBeInTheDocument();
	});

	it.each([
		["an answer", (settle: { resolve: (v: unknown) => void }) => settle.resolve({ success: false, error: "late refusal" }), "late refusal"],
		["a failure", (settle: { reject: (e: unknown) => void }) => settle.reject(new Error("late crash")), "late crash"],
	])("ignores %s that comes after the dialog closed", async (_name, finish, message) => {
		const settle = {} as { resolve: (v: unknown) => void; reject: (e: unknown) => void };
		api.getGitBranches.mockReturnValue(
			new Promise((resolve, reject) => Object.assign(settle, { resolve, reject })),
		);
		const view = show();
		view.rerender({ open: false });
		await act(async () => finish(settle));
		expect(screen.queryByText(message)).toBeNull();
		expect(screen.queryByText("Syncing...")).toBeNull();
	});
});

describe("SyncFromBranchDialog: syncing", () => {
	beforeEach(() => {
		api.getGitBranches.mockResolvedValue({ success: true, data: ["main", "origin/main"] });
	});

	it("cannot sync before a branch is picked", async () => {
		show();
		await screen.findByRole("button", { name: "main" });
		expect(syncButton()).toBeDisabled();
	});

	it("rebases when that strategy is chosen, then offers to close", async () => {
		let answer: ((value: unknown) => void) | undefined;
		api.syncWorktreeFromBranch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const view = show();
		await pickBranch("origin/main");
		fireEvent.click(screen.getByRole("button", { name: /Replay worktree commits/ }));
		fireEvent.click(syncButton());

		expect(await screen.findByText("Syncing...")).toBeInTheDocument();
		expect(api.syncWorktreeFromBranch).toHaveBeenCalledWith("task-1", "origin/main", "rebase");
		expect(branchSelect()).toBeDisabled();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

		await act(async () => answer?.({ success: true, data: { success: true, message: "Rebased 3 commits" } }));
		expect(screen.getByText("Rebased 3 commits")).toBeInTheDocument();
		// Done: the sync button stays off and the footer button says Close.
		expect(syncButton()).toBeDisabled();
		const [close] = screen.getAllByRole("button", { name: "Close" });
		fireEvent.click(close);
		expect(view.onOpenChange).toHaveBeenCalledWith(false);
	});

	it("goes back to merge when the merge card is chosen again", async () => {
		api.syncWorktreeFromBranch.mockResolvedValue({ success: true, data: { success: true, message: "ok" } });
		show();
		await pickBranch("main");
		fireEvent.click(screen.getByRole("button", { name: /Replay worktree commits/ }));
		fireEvent.click(screen.getByRole("button", { name: /Create a merge commit/ }));
		fireEvent.click(syncButton());
		await waitFor(() =>
			expect(api.syncWorktreeFromBranch).toHaveBeenCalledWith("task-1", "main", "merge"),
		);
	});

	it("lists the first eight conflicting files and counts the rest", async () => {
		const files = Array.from({ length: 10 }, (_, i) => `src/file-${i}.ts`);
		api.syncWorktreeFromBranch.mockResolvedValue({
			success: true,
			data: { success: false, message: "Conflicts in 10 files", conflictFiles: files },
		});
		show();
		await pickBranch("main");
		fireEvent.click(syncButton());
		expect(await screen.findByText("Conflicts in 10 files")).toBeInTheDocument();
		expect(screen.getByText("• src/file-7.ts")).toBeInTheDocument();
		expect(screen.queryByText("• src/file-8.ts")).toBeNull();
		expect(screen.getByText("+ 2 more")).toBeInTheDocument();
		// A failed sync can be tried again, and the footer still says Cancel.
		expect(syncButton()).toBeEnabled();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
	});

	it("lists every conflicting file when there are eight or fewer", async () => {
		api.syncWorktreeFromBranch.mockResolvedValue({
			success: true,
			data: { success: false, message: "Conflict", conflictFiles: ["a.ts"] },
		});
		show();
		await pickBranch("main");
		fireEvent.click(syncButton());
		expect(await screen.findByText("• a.ts")).toBeInTheDocument();
		expect(screen.queryByText(/more$/)).toBeNull();
	});

	it.each([
		["the refusal's error", { success: false, error: "worktree is dirty" }, "worktree is dirty"],
		["a generic error for a bare refusal", { success: false }, "An unexpected error occurred during sync"],
		["a generic error for an empty conflict list", { success: true, data: { success: false, message: "", conflictFiles: [] } }, "An unexpected error occurred during sync"],
	])("shows %s", async (_name, answer, message) => {
		api.syncWorktreeFromBranch.mockResolvedValue(answer);
		show();
		await pickBranch("main");
		fireEvent.click(syncButton());
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(screen.queryByRole("listitem")).toBeNull();
	});

	it.each([
		["the thrown error's message", new Error("ipc closed"), "ipc closed"],
		["a generic error for anything else thrown", 42, "An unexpected error occurred during sync"],
	])("shows %s", async (_name, thrown, message) => {
		api.syncWorktreeFromBranch.mockRejectedValue(thrown);
		show();
		await pickBranch("main");
		fireEvent.click(syncButton());
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(syncButton()).toBeEnabled();
	});

	it("forgets the branch and the result once closed and opened again", async () => {
		api.syncWorktreeFromBranch.mockResolvedValue({ success: true, data: { success: true, message: "Merged" } });
		const view = show();
		await pickBranch("main");
		fireEvent.click(syncButton());
		await screen.findByText("Merged");

		view.rerender({ open: false });
		view.rerender({ open: true });
		await screen.findByRole("button", { name: "main" });
		expect(screen.queryByText("Merged")).toBeNull();
		expect(branchSelect()).toHaveAttribute("data-value", "");
		expect(syncButton()).toBeDisabled();
		expect(api.getGitBranches).toHaveBeenCalledTimes(2);
	});
});
