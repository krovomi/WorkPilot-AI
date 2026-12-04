/**
 * "Use from other apps", the rest: copying a client's configuration (shown
 * instead when the clipboard refuses), an out-of-date entry, and a write
 * refused without a reason.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardMcpClientStatus } from "../../../../../shared/types";
import { BoardMcpIntegration } from "../BoardMcpIntegration";

const client = (overrides: Partial<BoardMcpClientStatus>): BoardMcpClientStatus => ({
	id: "cursor",
	detected: true,
	state: "absent",
	location: "~/.cursor/mcp.json",
	writable: true,
	snippet: '{"mcpServers":{}}',
	...overrides,
});

const getBoardMcpStatus = vi.fn();
const applyBoardMcp = vi.fn();
const writeText = vi.fn();

let api: Record<string, unknown>;
beforeEach(() => {
	getBoardMcpStatus.mockReset().mockResolvedValue({
		success: true,
		data: {
			serverName: "workpilot-demo",
			command: "python3",
			args: [],
			clients: [client({}), client({ id: "codex", state: "stale", location: "~/.codex/config.toml" })],
		},
	});
	applyBoardMcp.mockReset();
	writeText.mockReset().mockResolvedValue(undefined);
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	Object.assign(api, { getBoardMcpStatus, applyBoardMcp });
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => {
	delete api.getBoardMcpStatus;
	delete api.applyBoardMcp;
	Reflect.deleteProperty(navigator, "clipboard");
	vi.useRealTimers();
});

const row = async (id: string) => {
	render(<BoardMcpIntegration projectId="p1" />);
	expect(screen.getByText("Looking for your AI apps…")).toBeInTheDocument();
	return screen.findByTestId(`board-mcp-${id}`);
};

describe("BoardMcpIntegration — more", () => {
	it("copies a client's configuration and marks the copy for two seconds", async () => {
		const cursor = await row("cursor");
		vi.useFakeTimers();
		const copy = within(cursor).getByRole("button", { name: "Copy the configuration" });
		await act(async () => fireEvent.click(copy));
		expect(writeText).toHaveBeenCalledWith('{"mcpServers":{}}');
		expect(copy.querySelector(".lucide-check")).not.toBeNull();
		act(() => vi.advanceTimersByTime(2000));
		expect(copy.querySelector(".lucide-check")).toBeNull();
	});

	it("shows the configuration when the clipboard refuses, and hides it again", async () => {
		writeText.mockRejectedValue(new Error("denied"));
		const cursor = await row("cursor");
		await act(async () =>
			fireEvent.click(within(cursor).getByRole("button", { name: "Copy the configuration" })),
		);
		expect(within(cursor).getByText('{"mcpServers":{}}')).toBeInTheDocument();
		fireEvent.click(within(cursor).getByText("Hide"));
		expect(within(cursor).queryByText('{"mcpServers":{}}')).not.toBeInTheDocument();
	});

	it("updates an out-of-date entry in place", async () => {
		applyBoardMcp.mockResolvedValue({
			success: true,
			data: client({ id: "codex", state: "current", location: "~/.codex/config.toml" }),
		});
		const codex = await row("codex");
		expect(within(codex).getByText("Out of date")).toBeInTheDocument();
		await act(async () => fireEvent.click(within(codex).getByRole("button", { name: "Update" })));
		expect(applyBoardMcp).toHaveBeenCalledWith("p1", "codex", true);
		expect(within(screen.getByTestId("board-mcp-codex")).getByText("Added")).toBeInTheDocument();
		expect(within(screen.getByTestId("board-mcp-cursor")).getByText("Not added")).toBeInTheDocument();
	});

	it("says a write failed even when no reason came back", async () => {
		applyBoardMcp.mockResolvedValue({ success: false });
		const cursor = await row("cursor");
		await act(async () => fireEvent.click(within(cursor).getByRole("button", { name: "Add" })));
		expect(within(cursor).getByText("Could not do it: unknown")).toBeInTheDocument();
	});

	it("says the clients could not be listed even when no reason came back", async () => {
		getBoardMcpStatus.mockResolvedValue({ success: false });
		render(<BoardMcpIntegration projectId="p1" />);
		expect(await screen.findByTestId("board-mcp-error")).toHaveTextContent("Could not do it: unknown");
	});
});
