/**
 * @vitest-environment jsdom
 */
/**
 * CreatePRDialog Tests
 *
 * Tests the Create PR dialog component functionality.
 */

import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";
import type { Task, WorktreeStatus } from "../../../../shared/types";
import { CreatePRDialog } from "./CreatePRDialog";

// Mock electronAPI
vi.mock("../../../../preload/api", () => ({}));

// Mock window.electronAPI
const mockOpenExternal = vi.fn();
const mockAnalyzeWorktreeImpact = vi.fn().mockResolvedValue({
	success: true,
	data: {
		success: true,
		body: "## Summary\n\nMocked body.",
		rating: "2",
		features: "Mocked feature",
	},
});
Object.defineProperty(window, "electronAPI", {
	value: {
		openExternal: mockOpenExternal,
		analyzeWorktreeImpact: mockAnalyzeWorktreeImpact,
	},
	writable: true,
});

describe("CreatePRDialog", () => {
	const mockOnOpenChange = vi.fn();
	const mockOnCreatePR = vi.fn();

	const mockTask: Task = {
		id: "task-123",
		specId: "spec-123",
		projectId: "project-123",
		title: "Implement user authentication",
		description: "Add login and registration functionality",
		status: "human_review",
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	};

	const mockWorktreeStatus: WorktreeStatus = {
		exists: true,
		worktreePath: "/path/to/worktree",
		branch: "auto-claude/implement-user-authentication",
		baseBranch: "develop",
		commitCount: 5,
		filesChanged: 10,
		additions: 200,
		deletions: 50,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mockOnCreatePR.mockResolvedValue({
			success: true,
			prUrl: "https://github.com/test/pr/1",
		});
	});

	it("should render dialog when open", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			// Check for the dialog title (h2 element)
			expect(
				screen.getByRole("heading", { name: /create pull request/i }),
			).toBeInTheDocument();
		});
	});

	it("should default PR title to task title", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			const titleInput = screen.getByLabelText(/pr title/i);
			expect(titleInput).toHaveValue("Implement user authentication");
		});
	});

	it("should default target branch to worktree base branch", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			const branchInput = screen.getByLabelText(/target branch/i);
			expect(branchInput).toHaveValue("develop");
		});
	});

	it("should display source branch info", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			expect(
				screen.getByText("auto-claude/implement-user-authentication"),
			).toBeInTheDocument();
		});
	});

	it("should display commit count and changes", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			// Use data-testid for stable test targeting
			const statsContainer = screen.getByTestId("pr-stats-container");
			expect(statsContainer).toBeInTheDocument();

			// Scope assertions to the stats container to avoid accidental matches elsewhere
			const stats = within(statsContainer);
			expect(stats.getByText("5")).toBeInTheDocument(); // commit count
			expect(stats.getByText("+200")).toBeInTheDocument(); // additions
			expect(stats.getByText("-50")).toBeInTheDocument(); // deletions
		});
	});

	it("should call onCreatePR with form values when Create PR is clicked", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByLabelText(/pr title/i)).toHaveValue(
				"Implement user authentication",
			);
		});

		// Find the submit button (not the heading) - it's the one with "Create Pull Request" text inside a button
		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(mockOnCreatePR).toHaveBeenCalledWith(
				expect.objectContaining({
					targetBranch: "develop",
					title: "Implement user authentication",
					draft: false,
				}),
			);
		});
	});

	it("should allow modifying PR title before creating", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByLabelText(/pr title/i)).toHaveValue(
				"Implement user authentication",
			);
		});

		const titleInput = screen.getByLabelText(/pr title/i);
		fireEvent.change(titleInput, { target: { value: "Custom PR Title" } });

		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(mockOnCreatePR).toHaveBeenCalledWith(
				expect.objectContaining({
					targetBranch: "develop",
					title: "Custom PR Title",
					draft: false,
				}),
			);
		});
	});

	it("should close dialog when Cancel is clicked", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		const cancelButton = screen.getByRole("button", { name: /cancel/i });
		fireEvent.click(cancelButton);

		await waitFor(() => {
			expect(mockOnOpenChange).toHaveBeenCalledWith(false);
		});
	});

	it("should show success state after PR is created", async () => {
		mockOnCreatePR.mockResolvedValue({
			success: true,
			prUrl: "https://github.com/test/repo/pull/123",
		});

		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(
				screen.getByText("https://github.com/test/repo/pull/123"),
			).toBeInTheDocument();
		});
	});

	it("should show error state when PR creation fails", async () => {
		mockOnCreatePR.mockResolvedValue({
			success: false,
			error: "Failed to push branch to remote",
		});

		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(
				screen.getByText("Failed to push branch to remote"),
			).toBeInTheDocument();
		});
	});

	it("should reset form when dialog is reopened", async () => {
		const { rerender } = render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		// Modify the title
		await waitFor(() => {
			expect(screen.getByLabelText(/pr title/i)).toHaveValue(
				"Implement user authentication",
			);
		});

		const titleInput = screen.getByLabelText(/pr title/i);
		fireEvent.change(titleInput, { target: { value: "Modified Title" } });
		expect(titleInput).toHaveValue("Modified Title");

		// Close dialog
		rerender(
			<CreatePRDialog
				open={false}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		// Reopen dialog
		rerender(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		// Should reset to task title
		await waitFor(() => {
			expect(screen.getByLabelText(/pr title/i)).toHaveValue(
				"Implement user authentication",
			);
		});
	});

	it("should call onCreatePR with draft: true when draft checkbox is checked", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		await waitFor(() => {
			expect(screen.getByLabelText(/pr title/i)).toHaveValue(
				"Implement user authentication",
			);
		});

		// Find and click the draft checkbox
		const draftCheckbox = screen.getByRole("checkbox", { name: "Create as draft PR" });
		fireEvent.click(draftCheckbox);

		// Create the PR
		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(mockOnCreatePR).toHaveBeenCalledWith(
				expect.objectContaining({
					targetBranch: "develop",
					title: "Implement user authentication",
					draft: true,
				}),
			);
		});
	});

	it("attaches the scenario walkthrough only when the person ticks it, after the warning", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);
		const walkthrough = await screen.findByRole("checkbox", {
			name: "Attach the scenario walkthrough (GIF) to the visual proof",
		});
		expect(walkthrough).not.toBeChecked();
		expect(walkthrough).toHaveAccessibleDescription(/every reader of the repository will see it/);
		const createButton = screen.getByRole("button", { name: /create pull request/i });

		fireEvent.click(createButton);
		await waitFor(() => expect(mockOnCreatePR).toHaveBeenCalledTimes(1));
		expect(mockOnCreatePR.mock.calls[0][0]).not.toHaveProperty("includeWalkthrough");
	});

	it("sends includeWalkthrough when the walkthrough is ticked", async () => {
		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);
		fireEvent.click(
			await screen.findByRole("checkbox", {
				name: "Attach the scenario walkthrough (GIF) to the visual proof",
			}),
		);
		fireEvent.click(screen.getByRole("button", { name: /create pull request/i }));
		await waitFor(() =>
			expect(mockOnCreatePR).toHaveBeenCalledWith(expect.objectContaining({ includeWalkthrough: true })),
		);
	});

	it("should show already exists message when PR already exists", async () => {
		mockOnCreatePR.mockResolvedValue({
			success: true,
			prUrl: "https://github.com/test/repo/pull/456",
			alreadyExists: true,
		});

		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			expect(screen.getByText(/already exists/i)).toBeInTheDocument();
			expect(
				screen.getByText("https://github.com/test/repo/pull/456"),
			).toBeInTheDocument();
		});
	});

	it("should show success state without link when prUrl is undefined", async () => {
		mockOnCreatePR.mockResolvedValue({
			success: true,
			prUrl: undefined,
		});

		render(
			<CreatePRDialog
				open={true}
				task={mockTask}
				worktreeStatus={mockWorktreeStatus}
				onOpenChange={mockOnOpenChange}
				onCreatePR={mockOnCreatePR}
			/>,
		);

		const createButton = screen.getByRole("button", {
			name: /create pull request/i,
		});
		fireEvent.click(createButton);

		await waitFor(() => {
			// Should show success message but no link
			expect(screen.getByText(/created/i)).toBeInTheDocument();
			// Should not have any PR link button (no prUrl to display)
			expect(screen.queryByTestId("pr-link-button")).not.toBeInTheDocument();
		});
	});

	// Régression : l'URL de la PR est stockée dans metadata.prUrl. Le dialog
	// doit détecter la PR existante même si task.prUrl (legacy) est absent.
	describe("existing PR detection via metadata.prUrl", () => {
		it("should switch to update mode when only metadata.prUrl is set", async () => {
			const azurePrUrl =
				"https://dev.azure.com/org/project/_git/repo/pullrequest/109169";
			const taskWithMetadataPr: Task = {
				...mockTask,
				metadata: { prUrl: azurePrUrl },
			};

			render(
				<CreatePRDialog
					open={true}
					task={taskWithMetadataPr}
					worktreeStatus={mockWorktreeStatus}
					onOpenChange={mockOnOpenChange}
					onCreatePR={mockOnCreatePR}
				/>,
			);

			await waitFor(() => {
				expect(
					screen.getByRole("heading", { name: /update pull request/i }),
				).toBeInTheDocument();
			});

			// Le lien vers la PR existante doit être affiché.
			expect(screen.getByText(azurePrUrl)).toBeInTheDocument();
		});
	});

	// IA2 : la revue croisée retient la PR ; seule la personne la crée quand même.
	describe("cross review", () => {
		const blocked = {
			success: false,
			error:
				"Cross review by openai / gpt-5.5 disagrees with this change (1 blocking problem(s)):\n- src/Orders.cs:42: DELETE /orders/{id} is missing.",
			crossReviewBlocked: true,
		};

		const renderDialog = (task: Task = mockTask) =>
			render(
				<CreatePRDialog
					open={true}
					task={task}
					worktreeStatus={mockWorktreeStatus}
					onOpenChange={mockOnOpenChange}
					onCreatePR={mockOnCreatePR}
				/>,
			);

		it("holds the PR back and lets the person create it anyway", async () => {
			mockOnCreatePR
				.mockResolvedValueOnce(blocked)
				.mockResolvedValueOnce({
					success: true,
					prUrl: "https://github.com/test/pr/2",
				});
			renderDialog();

			fireEvent.click(screen.getByRole("button", { name: /create pull request/i }));

			const alert = await screen.findByRole("alert");
			expect(alert).toHaveTextContent(/cross review disagrees/i);
			expect(alert).toHaveTextContent("src/Orders.cs:42");
			expect(mockOnCreatePR.mock.calls[0][0].allowCrossReviewDisagreement).toBe(
				undefined,
			);
			expect(
				screen.queryByRole("button", { name: /retry/i }),
			).not.toBeInTheDocument();

			fireEvent.click(screen.getByRole("button", { name: /create anyway/i }));

			await waitFor(() => expect(mockOnCreatePR).toHaveBeenCalledTimes(2));
			expect(mockOnCreatePR.mock.calls[1][0].allowCrossReviewDisagreement).toBe(
				true,
			);
		});

		it("offers no override for any other failure", async () => {
			mockOnCreatePR.mockResolvedValue({ success: false, error: "push rejected" });
			renderDialog();

			fireEvent.click(screen.getByRole("button", { name: /create pull request/i }));

			await screen.findByText("push rejected");
			expect(
				screen.queryByRole("button", { name: /create anyway/i }),
			).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
		});

		it("shows the last verdict before the PR is created", async () => {
			renderDialog({
				...mockTask,
				crossReview: {
					verdict: "inconclusive",
					provider: "openai",
					model: "gpt-5.5",
					blockers: 0,
				},
			});

			expect(
				await screen.findByText(/no usable verdict.*not an approval/i),
			).toBeInTheDocument();
		});
	});

	describe("impact fields when the analyzer rated nothing", () => {
		it("shows 'not rated' in the app language but still sends the PR-body fallback", async () => {
			mockAnalyzeWorktreeImpact.mockResolvedValueOnce({
				success: true,
				data: {
					success: true,
					body: "## Summary\n\nBody.",
					rating: "N/A",
					features: "Non evalue",
				},
			});
			render(
				<CreatePRDialog
					open={true}
					task={mockTask}
					worktreeStatus={mockWorktreeStatus}
					onOpenChange={mockOnOpenChange}
					onCreatePR={mockOnCreatePR}
				/>,
			);

			const features = await screen.findByLabelText(/impacted feature/i);
			await waitFor(() => expect(features).toBeEnabled());
			expect(features).toHaveValue("");
			expect(features).toHaveAttribute("placeholder", "Not rated");

			fireEvent.click(
				screen.getByRole("button", { name: /create pull request/i }),
			);
			await waitFor(() => expect(mockOnCreatePR).toHaveBeenCalled());
			const { customBody } = mockOnCreatePR.mock.calls[0][0];
			expect(customBody).toContain("Note de l'impact (1 à 5) : N/A");
			expect(customBody).toContain(
				"Fonctionnalité(s) impactée(s) : Non evalue",
			);
		});

		it.each([
			["omits both values", {}],
			["returns a blank rating", { rating: " ", features: "" }],
		])("sends the PR-body fallback when the analyzer %s", async (_case, data) => {
			mockAnalyzeWorktreeImpact.mockResolvedValueOnce({
				success: true,
				data: { success: true, body: "Body.", ...data },
			});
			render(
				<CreatePRDialog
					open={true}
					task={mockTask}
					worktreeStatus={mockWorktreeStatus}
					onOpenChange={mockOnOpenChange}
					onCreatePR={mockOnCreatePR}
				/>,
			);

			const features = await screen.findByLabelText(/impacted feature/i);
			await waitFor(() => expect(features).toBeEnabled());
			expect(features).toHaveAttribute("placeholder", "Not rated");
			fireEvent.click(
				screen.getByRole("button", { name: /create pull request/i }),
			);
			await waitFor(() => expect(mockOnCreatePR).toHaveBeenCalled());
			const { customBody } = mockOnCreatePR.mock.calls[0][0];
			expect(customBody).toContain("Note de l'impact (1 à 5) : N/A");
			expect(customBody).toContain(
				"Fonctionnalité(s) impactée(s) : Non evalue",
			);
		});

		it("keeps the analyzer's features when it named some", async () => {
			render(
				<CreatePRDialog
					open={true}
					task={mockTask}
					worktreeStatus={mockWorktreeStatus}
					onOpenChange={mockOnOpenChange}
					onCreatePR={mockOnCreatePR}
				/>,
			);

			expect(
				await screen.findByDisplayValue("Mocked feature"),
			).toBeInTheDocument();
		});
	});
});
