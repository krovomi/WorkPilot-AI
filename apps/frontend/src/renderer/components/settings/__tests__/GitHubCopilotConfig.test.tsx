/**
 * GitHubCopilotConfig — the compact Copilot page: status line, sign in through
 * the `gh` terminal, sign out, test, refresh, and the Personal Access Token
 * fallback. The main process only ever hands back the token's mask.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_SECRET } from "../../../../shared/constants/secrets";
import type { UseGitHubCopilotReturn } from "../../../hooks/useGitHubCopilot";
import { GitHubCopilotConfig } from "../GitHubCopilotConfig";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

type TerminalProps = {
	terminalId: string;
	profileName: string;
	onClose: () => void;
	onAuthSuccess: (username?: string) => Promise<void>;
	onAuthError: (message: string) => void;
};
vi.mock("../GitHubCopilotAuthTerminal", () => ({
	GitHubCopilotAuthTerminal: (props: TerminalProps) => (
		<div data-testid="auth-terminal" data-profile={props.profileName} data-id={props.terminalId}>
			<button type="button" onClick={() => props.onAuthSuccess("octo")}>
				signed in as octo
			</button>
			<button type="button" onClick={() => props.onAuthSuccess()}>
				signed in
			</button>
			<button type="button" onClick={() => props.onAuthError("denied by GitHub")}>
				refused
			</button>
			<button type="button" onClick={props.onClose}>
				closed
			</button>
		</div>
	),
}));

let hook: UseGitHubCopilotReturn;
vi.mock("../../../hooks/useGitHubCopilot", () => ({ useGitHubCopilot: () => hook }));

function makeHook(overrides: Partial<UseGitHubCopilotReturn> = {}): UseGitHubCopilotReturn {
	return {
		status: { installed: true, authenticated: false },
		config: { enabled: false },
		isLoading: false,
		error: null,
		setToken: vi.fn().mockResolvedValue(undefined),
		removeToken: vi.fn().mockResolvedValue(undefined),
		authenticate: vi.fn(),
		logout: vi.fn().mockResolvedValue(undefined),
		testConnection: vi.fn().mockResolvedValue({ success: true, message: "hello" }),
		refreshStatus: vi.fn().mockResolvedValue(undefined),
		clearError: vi.fn(),
		...overrides,
	};
}

const lastToast = () => toast.mock.lastCall?.[0];
const button = (name: RegExp | string) => screen.getByRole("button", { name });

beforeEach(() => {
	vi.clearAllMocks();
	hook = makeHook();
});

describe("GitHubCopilotConfig — status", () => {
	it("says it is loading", () => {
		hook = makeHook({ isLoading: true });
		render(<GitHubCopilotConfig />);
		expect(screen.getByText("Loading...")).toBeInTheDocument();
		expect(button(/Sign in/)).toBeDisabled();
		expect(button("Refresh")).toBeDisabled();
	});

	it("says the GitHub CLI is missing and cannot sign in", () => {
		hook = makeHook({ status: { installed: false, authenticated: false } });
		render(<GitHubCopilotConfig />);
		expect(screen.getByText("GitHub CLI not installed")).toBeInTheDocument();
		expect(button(/Sign in/)).toBeDisabled();
	});

	it("shows who is signed in and the gh version", () => {
		hook = makeHook({
			status: { installed: true, authenticated: true, username: "octo", version: "gh version 2.63.1 (2026-10-01)" },
		});
		render(<GitHubCopilotConfig />);
		expect(screen.getByText("signed in as octo")).toBeInTheDocument();
		expect(screen.getByText("• gh 2.63.1")).toBeInTheDocument();
		expect(screen.getByText("Authenticated")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Sign in/ })).not.toBeInTheDocument();
	});

	it("shows a signed-in status without a name or a readable version", () => {
		hook = makeHook({ status: { installed: true, authenticated: true, version: "unknown" } });
		render(<GitHubCopilotConfig />);
		expect(screen.getAllByText("Authenticated")).toHaveLength(2);
		expect(screen.queryByText(/• gh/)).not.toBeInTheDocument();
	});

	it("shows a signed-out status with the version, and the hook's error", () => {
		hook = makeHook({ status: { installed: true, authenticated: false, version: "2.40" }, error: "gh crashed" });
		render(<GitHubCopilotConfig />);
		expect(screen.getAllByText("Not authenticated")).toHaveLength(2);
		expect(screen.getByText("• gh 2.40")).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("gh crashed");
		expect(screen.queryByRole("button", { name: "Test" })).not.toBeInTheDocument();
	});

	it("refreshes the status", () => {
		render(<GitHubCopilotConfig />);
		fireEvent.click(button("Refresh"));
		expect(hook.refreshStatus).toHaveBeenCalled();
	});
});

describe("GitHubCopilotConfig — sign in and out", () => {
	it("opens the gh terminal, and thanks the person by name once signed in", async () => {
		render(<GitHubCopilotConfig />);
		fireEvent.click(button(/Sign in/));
		const terminal = screen.getByTestId("auth-terminal");
		expect(terminal.dataset.profile).toBe("GitHub Copilot");
		expect(terminal.dataset.id).toMatch(/^copilot-auth-\d+$/);

		await act(async () => fireEvent.click(button("signed in as octo")));
		expect(hook.refreshStatus).toHaveBeenCalled();
		expect(lastToast()).toEqual({
			title: "Authentication successful",
			description: "You are now signed in to GitHub Copilot. (octo)",
		});
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();
	});

	it("thanks the person without a name, reports a refusal, and closes", async () => {
		render(<GitHubCopilotConfig />);
		fireEvent.click(button(/Sign in/));
		await act(async () => fireEvent.click(button("signed in")));
		expect(lastToast()).toEqual({
			title: "Authentication successful",
			description: "You are now signed in to GitHub Copilot.",
		});

		fireEvent.click(button(/Sign in/));
		fireEvent.click(button("refused"));
		expect(lastToast()).toEqual({
			variant: "destructive",
			title: "Authentication failed",
			description: "denied by GitHub",
		});
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();

		fireEvent.click(button(/Sign in/));
		fireEvent.click(button("closed"));
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();
	});

	it("signs out, or says why it could not", async () => {
		hook = makeHook({ status: { installed: true, authenticated: true } });
		render(<GitHubCopilotConfig />);
		await act(async () => fireEvent.click(button(/Sign out/)));
		expect(lastToast()).toEqual({
			title: "Signed out",
			description: "You have been signed out of GitHub Copilot.",
		});

		vi.mocked(hook.logout).mockRejectedValueOnce(new Error("gh refused"));
		await act(async () => fireEvent.click(button(/Sign out/)));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Sign-out failed", description: "gh refused" });

		vi.mocked(hook.logout).mockImplementationOnce(() => Promise.reject("odd"));
		await act(async () => fireEvent.click(button(/Sign out/)));
		expect(lastToast()).toMatchObject({ description: "An unknown error occurred." });
	});

	it("tests the connection and reports either outcome", async () => {
		hook = makeHook({ status: { installed: true, authenticated: true } });
		render(<GitHubCopilotConfig />);
		let finish!: (value: { success: boolean; message: string }) => void;
		vi.mocked(hook.testConnection).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		fireEvent.click(button("Test"));
		expect(button("Testing...")).toBeDisabled();
		await act(async () => finish({ success: true, message: "Copilot answered" }));
		expect(lastToast()).toEqual({ variant: "default", title: "Connection successful", description: "Copilot answered" });
		expect(button("Test")).not.toBeDisabled();

		vi.mocked(hook.testConnection).mockResolvedValueOnce({ success: false, message: "no seat" });
		await act(async () => fireEvent.click(button("Test")));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Connection failed", description: "no seat" });
	});
});

describe("GitHubCopilotConfig — Personal Access Token", () => {
	const field = () => screen.getByLabelText("Personal Access Token") as HTMLInputElement;
	const open = () => fireEvent.click(button("Use a Personal Access Token instead"));

	it("opens and hides the token field, which needs a token to save", () => {
		render(<GitHubCopilotConfig />);
		open();
		expect(field()).toHaveAttribute("type", "password");
		expect(field().value).toBe("");
		expect(button("Save token")).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
		fireEvent.change(field(), { target: { value: "   " } });
		expect(button("Save token")).toBeDisabled();
		fireEvent.click(button("Hide"));
		expect(screen.queryByLabelText("Personal Access Token")).not.toBeInTheDocument();
	});

	it("saves a typed token trimmed, clears the error, and closes the field", async () => {
		render(<GitHubCopilotConfig />);
		open();
		fireEvent.change(field(), { target: { value: "  ghp_test0000  " } });
		expect(hook.clearError).toHaveBeenCalled();
		await act(async () => fireEvent.click(button("Save token")));
		expect(hook.setToken).toHaveBeenCalledWith("ghp_test0000");
		expect(lastToast()).toEqual({ title: "Token saved", description: "Your Personal Access Token has been saved." });
		expect(screen.queryByLabelText("Personal Access Token")).not.toBeInTheDocument();
	});

	it("keeps the field open when the token is refused", async () => {
		render(<GitHubCopilotConfig />);
		open();
		fireEvent.change(field(), { target: { value: "nope" } });
		vi.mocked(hook.setToken).mockRejectedValueOnce(new Error("Invalid GitHub token format"));
		await act(async () => fireEvent.click(button("Save token")));
		expect(lastToast()).toEqual({
			variant: "destructive",
			title: "Save failed",
			description: "Invalid GitHub token format",
		});
		vi.mocked(hook.setToken).mockImplementationOnce(() => Promise.reject("odd"));
		await act(async () => fireEvent.click(button("Save token")));
		expect(lastToast()).toMatchObject({ description: "An unknown error occurred." });
		expect(field()).toBeInTheDocument();
	});

	it("shows only the saved token's mask, and sends the mask back untouched to keep it", async () => {
		hook = makeHook({ config: { enabled: true, token: MASKED_SECRET } });
		render(<GitHubCopilotConfig />);
		open();
		expect(field().value).toBe(MASKED_SECRET);
		await act(async () => fireEvent.click(button("Save token")));
		expect(hook.setToken).toHaveBeenCalledWith(MASKED_SECRET);
	});

	it("removes the saved token, or says why it could not", async () => {
		hook = makeHook({ config: { enabled: true, token: MASKED_SECRET } });
		render(<GitHubCopilotConfig />);
		open();
		vi.mocked(hook.removeToken).mockRejectedValueOnce(new Error("disk full"));
		await act(async () => fireEvent.click(button("Remove")));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Removal failed", description: "disk full" });
		expect(field().value).toBe(MASKED_SECRET);

		vi.mocked(hook.removeToken).mockImplementationOnce(() => Promise.reject("odd"));
		await act(async () => fireEvent.click(button("Remove")));
		expect(lastToast()).toMatchObject({ description: "An unknown error occurred." });

		await act(async () => fireEvent.click(button("Remove")));
		expect(lastToast()).toEqual({
			title: "Token removed",
			description: "Your Personal Access Token has been removed.",
		});
		expect(field().value).toBe("");
	});
});
