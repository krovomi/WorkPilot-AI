/**
 * MCP access to the team server, the rest: the access and duration chosen,
 * the copy buttons, a revoked token that was on screen, and every refusal
 * the server can answer, with or without a reason.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerAccessToken } from "../../../../shared/types/board-mcp";
import { formatAppDate } from "../../../lib/date-format";
import { ServerMcpSettings } from "../ServerMcpSettings";
import { pick, selects } from "./select-stub";

vi.mock("../../ui", async (importOriginal) => ({
	...(await importOriginal<object>()),
	...(await import("./select-stub")),
}));

const listed: ServerAccessToken = {
	id: "11111111-1111-4111-8111-111111111111",
	name: "Codex laptop",
	prefix: "wpat_abc123",
	scope: "read",
	createdAt: "2026-11-01T10:00:00Z",
	expiresAt: "2027-01-30T10:00:00Z",
	lastUsedAt: "2026-11-20T08:00:00Z",
};
const created = {
	...listed,
	id: "22222222-2222-4222-8222-222222222222",
	name: "Gemini",
	scope: "write" as const,
	token: "wpat_SECRETsecretSECRETsecret",
	mcpUrl: "https://team.example.com/mcp",
};

const serverAuth = {
	listAccessTokens: vi.fn(),
	createAccessToken: vi.fn(),
	revokeAccessToken: vi.fn(),
};
const writeText = vi.fn();

let api: Record<string, unknown>;
beforeEach(() => {
	serverAuth.listAccessTokens.mockReset().mockResolvedValue({ success: true, data: [listed] });
	serverAuth.createAccessToken.mockReset().mockResolvedValue({ success: true, data: created });
	serverAuth.revokeAccessToken.mockReset().mockResolvedValue({ success: true });
	writeText.mockReset().mockResolvedValue(undefined);
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	api.serverAuth = serverAuth;
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
	delete api.serverAuth;
	Reflect.deleteProperty(navigator, "clipboard");
	vi.useRealTimers();
});

const makeToken = async () => {
	render(<ServerMcpSettings />);
	fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Gemini" } });
	await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create a token" })));
	return screen.getByTestId("server-mcp-created");
};
const copied = (button: HTMLElement) => button.querySelector(".lucide-check") !== null;

describe("ServerMcpSettings — choices and copy", () => {
	it("shows a read token's last use", async () => {
		render(<ServerMcpSettings />);
		const row = await screen.findByTestId(`server-mcp-token-${listed.id}`);
		expect(within(row).getByText("Read only")).toBeInTheDocument();
		expect(
			within(row).getByText(new RegExp(`last used ${formatAppDate(listed.lastUsedAt ?? "")}`)),
		).toBeInTheDocument();
	});

	it("creates a write token for a year", async () => {
		const { container } = render(<ServerMcpSettings />);
		const [scope, ttl] = selects(container);
		act(() => pick(scope, "write"));
		act(() => pick(ttl, "365"));
		expect(scope).toHaveAttribute("data-value", "write");
		expect(ttl).toHaveAttribute("data-value", "365");
		fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "CI" } });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create a token" })));
		expect(serverAuth.createAccessToken).toHaveBeenCalledWith("CI", "write", 365);
		expect(screen.getByLabelText("Token name")).toHaveValue("");
	});

	it("copies the token and the entry, and marks each copy for two seconds", async () => {
		const panel = await makeToken();
		vi.useFakeTimers();
		const copyToken = within(panel).getByRole("button", { name: "Copy the token" });
		await act(async () => fireEvent.click(copyToken));
		expect(writeText).toHaveBeenLastCalledWith(created.token);
		expect(copied(copyToken)).toBe(true);
		const copyEntry = within(panel).getByRole("button", { name: "Copy the entry" });
		await act(async () => fireEvent.click(copyEntry));
		expect(writeText).toHaveBeenLastCalledWith(
			within(panel).getByTestId("server-mcp-snippet").textContent,
		);
		act(() => vi.advanceTimersByTime(2000));
		expect(copied(copyToken)).toBe(false);
		expect(copied(copyEntry)).toBe(false);
	});

	it("leaves the token on screen when the clipboard refuses", async () => {
		writeText.mockRejectedValue(new Error("denied"));
		const panel = await makeToken();
		const copyToken = within(panel).getByRole("button", { name: "Copy the token" });
		await act(async () => fireEvent.click(copyToken));
		expect(copied(copyToken)).toBe(false);
		expect(within(panel).getByText(created.token)).toBeInTheDocument();
	});

	it("hides the token on screen once it is revoked", async () => {
		serverAuth.listAccessTokens.mockResolvedValue({ success: true, data: [created] });
		await makeToken();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Revoke Gemini" })));
		expect(serverAuth.revokeAccessToken).toHaveBeenCalledWith(created.id);
		expect(screen.queryByTestId("server-mcp-created")).not.toBeInTheDocument();
	});

	it("keeps the token on screen when another one is revoked", async () => {
		serverAuth.listAccessTokens.mockResolvedValue({ success: true, data: [listed, created] });
		await makeToken();
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Revoke Codex laptop" })),
		);
		expect(screen.getByTestId("server-mcp-created")).toBeInTheDocument();
	});
});

describe("ServerMcpSettings — refusals", () => {
	it("lists nothing when the server answers without a list", async () => {
		serverAuth.listAccessTokens.mockResolvedValue({ success: true });
		render(<ServerMcpSettings />);
		expect(await screen.findByText("No access token yet.")).toBeInTheDocument();
	});

	it.each([
		["its reason", "Signed out", "Signed out"],
		["a generic message", undefined, "The server could not be reached"],
	])("says the list failed with %s", async (_, error, shown) => {
		serverAuth.listAccessTokens.mockResolvedValue({ success: false, error });
		render(<ServerMcpSettings />);
		expect(await screen.findByRole("alert")).toHaveTextContent(shown);
	});

	it("treats a creation that returns no token as a failure", async () => {
		serverAuth.createAccessToken.mockResolvedValue({ success: true });
		render(<ServerMcpSettings />);
		fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "x" } });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create a token" })));
		expect(screen.getByRole("alert")).toHaveTextContent("The server could not be reached");
		expect(screen.queryByTestId("server-mcp-created")).not.toBeInTheDocument();
		expect(screen.getByLabelText("Token name")).toHaveValue("x");
	});

	it.each([
		["its reason", "Token already revoked", "Token already revoked"],
		["a generic message", undefined, "The server could not be reached"],
	])("says a revocation failed with %s", async (_, error, shown) => {
		serverAuth.revokeAccessToken.mockResolvedValue({ success: false, error });
		render(<ServerMcpSettings />);
		await screen.findByTestId(`server-mcp-token-${listed.id}`);
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Revoke Codex laptop" })),
		);
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(shown));
	});
});
