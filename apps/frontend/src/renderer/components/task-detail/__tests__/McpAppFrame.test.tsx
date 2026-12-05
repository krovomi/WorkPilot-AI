/**
 * @vitest-environment jsdom
 *
 * One MCP App view in its frame: opened by id through the main process,
 * closed when the panel goes, and answering only its own frame's messages.
 */
import { act, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import { McpAppFrame } from "../McpAppFrame";

const opened = {
	viewId: "0123456789abcdef",
	server: "weather",
	tool: "forecast",
	createdAt: 1,
	url: "workpilot-mcp-app://aaaa/",
	token: "aaaa",
	toolInput: { city: "Paris" },
	toolResult: { content: [] },
	prefersBorder: false,
};

const api = { openMcpAppView: vi.fn(), closeMcpAppView: vi.fn() };
const original = (globalThis as { electronAPI?: unknown }).electronAPI;

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.openMcpAppView.mockResolvedValue({ success: true, data: opened });
	api.closeMcpAppView.mockResolvedValue({ success: true });
});

afterEach(() => {
	document.documentElement.classList.remove("dark");
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

function frameProps() {
	return { taskId: "t1", viewId: opened.viewId, hostVersion: "3.1.0" };
}

describe("McpAppFrame opening", () => {
	it("says a view cannot be shown when the bridge has no way to open it", () => {
		(globalThis as { electronAPI?: unknown }).electronAPI = {};
		render(<McpAppFrame {...frameProps()} />);
		expect(screen.getByText("This view can no longer be shown.")).toBeInTheDocument();
	});

	it("shows the main process's reason, or its own, when a view does not open", async () => {
		api.openMcpAppView.mockResolvedValueOnce({ success: false, error: "view expired" });
		const first = render(<McpAppFrame {...frameProps()} />);
		expect(await screen.findByText("view expired")).toBeInTheDocument();
		first.unmount();

		api.openMcpAppView.mockResolvedValueOnce({ success: true });
		const second = render(<McpAppFrame {...frameProps()} />);
		expect(await screen.findByText("This view can no longer be shown.")).toBeInTheDocument();
		second.unmount();

		api.openMcpAppView.mockRejectedValueOnce(new Error("bridge"));
		render(<McpAppFrame {...frameProps()} />);
		expect(await screen.findByText("This view can no longer be shown.")).toBeInTheDocument();
	});

	it("closes a view that opened after the panel went, and drops a late failure", async () => {
		const answers: ((value: unknown) => void)[] = [];
		const failures: ((reason: unknown) => void)[] = [];
		api.openMcpAppView
			.mockReturnValueOnce(new Promise((resolve) => answers.push(resolve)))
			.mockReturnValueOnce(new Promise((resolve) => answers.push(resolve)))
			.mockReturnValueOnce(new Promise((_resolve, reject) => failures.push(reject)));
		for (let i = 0; i < 3; i += 1) render(<McpAppFrame {...frameProps()} />).unmount();
		await act(async () => {
			answers[0]({ success: true, data: opened });
			answers[1]({ success: false, error: "late" });
			failures[0](new Error("late"));
		});
		expect(api.closeMcpAppView).toHaveBeenCalledTimes(1);
		expect(api.closeMcpAppView).toHaveBeenCalledWith("aaaa");
		expect(screen.queryByText("late")).not.toBeInTheDocument();
	});

	it("waits for the view, then frames it without a border unless it asks for one", async () => {
		const { unmount } = render(<McpAppFrame {...frameProps()} />);
		expect(screen.getByText("Loading the view…")).toBeInTheDocument();
		const frame = await screen.findByTestId("mcp-app-frame");
		expect(frame).toHaveClass("border-0");
		expect(frame).toHaveAttribute("title", "MCP App view: weather · forecast");
		unmount();
		expect(api.closeMcpAppView).toHaveBeenCalledWith("aaaa");
	});
});

describe("McpAppFrame messages", () => {
	function send(source: MessageEventSource | null, data: unknown) {
		act(() => {
			window.dispatchEvent(new MessageEvent("message", { data, source }));
		});
	}

	/** The frame, once its message listener is in place (a passive effect). */
	async function openFrame(): Promise<HTMLIFrameElement> {
		render(<McpAppFrame {...frameProps()} />);
		const frame = (await screen.findByTestId("mcp-app-frame")) as HTMLIFrameElement;
		await act(async () => undefined);
		return frame;
	}

	it("answers its own frame with the host context, and ignores any other window", async () => {
		document.documentElement.classList.add("dark");
		const frame = await openFrame();
		const view = frame.contentWindow as Window;
		const post = vi.spyOn(view, "postMessage");

		send(window, { jsonrpc: "2.0", id: 1, method: "ui/initialize" });
		expect(post).not.toHaveBeenCalled();

		send(view, { jsonrpc: "2.0", id: 2, method: "ui/initialize" });
		expect(post).toHaveBeenCalledTimes(1);
		const [reply, target] = post.mock.calls[0];
		expect(target).toBe("*");
		expect(reply).toMatchObject({
			id: 2,
			result: {
				hostInfo: { name: "WorkPilot AI", version: "3.1.0" },
				hostContext: { theme: "dark", locale: "en", containerDimensions: { width: 0 } },
			},
		});

		send(view, { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 900 } });
		expect(frame.style.height).toBe("900px");
	});

	it("tells a light theme to the view", async () => {
		const frame = await openFrame();
		const post = vi.spyOn(frame.contentWindow as Window, "postMessage");
		send(frame.contentWindow, { jsonrpc: "2.0", id: 1, method: "ui/initialize" });
		await waitFor(() =>
			expect(post.mock.calls[0][0]).toMatchObject({
				result: { hostContext: { theme: "light" } },
			}),
		);
	});
});
