/** @vitest-environment jsdom */
/**
 * Claude's accounts at their edges: a bridge that throws, a save refused, a
 * rename left empty or cancelled, a deletion not confirmed, the sign-in
 * terminal closed without signing in.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type { ClaudeProfile } from "../../../../../shared/types";
import { ClaudeAccounts } from "../ClaudeAccounts";

const confirmAction = vi.fn();
vi.mock("@/components/ui/confirm-dialog", () => ({
	confirmAction: (...args: unknown[]) => confirmAction(...args),
}));
vi.mock("../../AuthTerminal", () => ({
	AuthTerminal: ({ profileName, onClose }: { profileName: string; onClose: () => void }) => (
		<button type="button" onClick={onClose}>
			{`close terminal ${profileName}`}
		</button>
	),
}));

const profile = (id: string, name: string, extra: Partial<ClaudeProfile> = {}): ClaudeProfile => ({
	id,
	name,
	isDefault: false,
	createdAt: new Date(0),
	isAuthenticated: true,
	...extra,
});

let profiles: ClaudeProfile[];
let activeProfileId: string;

const bridge = {
	getClaudeProfiles: vi.fn(async () => ({ success: true, data: { profiles, activeProfileId } })),
	setActiveClaudeProfile: vi.fn(async (id: string) => {
		activeProfileId = id;
		return { success: true };
	}),
	requestAllProfilesUsage: vi.fn(),
	saveClaudeProfile: vi.fn(async (input: ClaudeProfile) => {
		profiles = [...profiles, { ...input, isAuthenticated: false }];
		return { success: true, data: input };
	}),
	authenticateClaudeProfile: vi.fn(async () => ({
		success: true,
		data: { terminalId: "t1", configDir: "/tmp/p" },
	})),
	renameClaudeProfile: vi.fn(async () => ({ success: true })),
	deleteClaudeProfile: vi.fn(async () => ({ success: true })),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockClear();
	confirmAction.mockReset();
	profiles = [
		profile("default", "Primary", { isDefault: true, email: "me@example.com" }),
		profile("p2", "Work", { isAuthenticated: false }),
	];
	activeProfileId = "default";
	(globalThis as { electronAPI?: unknown }).electronAPI = bridge;
});

afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
});

function row(id: string): HTMLElement {
	const element = screen
		.getAllByTestId("ai-account")
		.find((candidate) => candidate.getAttribute("data-account") === id);
	if (!element) throw new Error(`no row ${id}`);
	return element;
}

describe("ClaudeAccounts, failures", () => {
	it("shows the error a bridge call throws, or the generic one", async () => {
		profiles[1].isAuthenticated = true;
		bridge.setActiveClaudeProfile.mockRejectedValueOnce(new Error("Keyring locked"));
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(within(row("p2")).getByRole("button", { name: /Use by default/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Keyring locked");

		bridge.setActiveClaudeProfile.mockRejectedValueOnce("odd");
		fireEvent.click(within(row("p2")).getByRole("button", { name: /Use by default/ }));
		await waitFor(() =>
			expect(screen.getByRole("alert")).toHaveTextContent("The default account could not be changed."),
		);
	});

	it("shows the error a sign-in throws, or the generic one", async () => {
		bridge.authenticateClaudeProfile.mockRejectedValueOnce(new Error("No pty"));
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(within(row("p2")).getByRole("button", { name: /Sign in/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("No pty");

		bridge.authenticateClaudeProfile.mockRejectedValueOnce(42);
		fireEvent.click(within(row("p2")).getByRole("button", { name: /Sign in/ }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The sign-in could not start."));
	});

	it("keeps the form open when the profile could not be saved", async () => {
		bridge.saveClaudeProfile.mockResolvedValueOnce({ success: false, error: "Disk full" } as never);
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client X" } });
		fireEvent.click(screen.getByRole("button", { name: "Add and sign in" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
		expect(screen.getByLabelText("Name")).toHaveValue("Client X");
		expect(bridge.authenticateClaudeProfile).not.toHaveBeenCalled();

		bridge.saveClaudeProfile.mockResolvedValueOnce({ success: true } as never);
		fireEvent.click(screen.getByRole("button", { name: "Add and sign in" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The account could not be saved."));

		bridge.saveClaudeProfile.mockRejectedValueOnce(new Error("Bridge gone"));
		fireEvent.click(screen.getByRole("button", { name: "Add and sign in" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Bridge gone"));

		bridge.saveClaudeProfile.mockRejectedValueOnce(null);
		fireEvent.click(screen.getByRole("button", { name: "Add and sign in" }));
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The account could not be saved."));
	});
});

describe("ClaudeAccounts, cancelling", () => {
	it("cancels adding an account", async () => {
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add an account" })).toBeInTheDocument();
	});

	it("does not save an empty name, keeps the form after a refused rename, and cancels it", async () => {
		bridge.renameClaudeProfile.mockResolvedValueOnce({ success: false, error: "Taken" } as never);
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(screen.getByRole("button", { name: "Rename Work" }));
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "   " } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(bridge.renameClaudeProfile).not.toHaveBeenCalled();

		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Job" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("Taken");
		expect(screen.getByLabelText("Name")).toHaveValue("Job");

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
		expect(within(row("p2")).getByText("Work")).toBeInTheDocument();
	});

	it("deletes nothing when the deletion is not confirmed", async () => {
		confirmAction.mockResolvedValue(false);
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(screen.getByRole("button", { name: "Delete Work" }));
		await waitFor(() => expect(confirmAction).toHaveBeenCalled());
		expect(bridge.deleteClaudeProfile).not.toHaveBeenCalled();
	});

	it("closes the sign-in terminal without signing in", async () => {
		render(<ClaudeAccounts />);
		await screen.findByText("Work");
		fireEvent.click(within(row("p2")).getByRole("button", { name: /Sign in/ }));
		fireEvent.click(await screen.findByRole("button", { name: "close terminal Work" }));
		expect(screen.queryByText("close terminal Work")).not.toBeInTheDocument();
	});
});
