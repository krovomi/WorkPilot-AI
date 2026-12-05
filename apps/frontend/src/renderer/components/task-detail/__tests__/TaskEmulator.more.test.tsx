/**
 * @vitest-environment jsdom
 *
 * The emulator tab around its preview: the status read back from the main
 * process, the server buttons, captures and pointed elements handed up by the
 * preview, and opening the shown page in a browser. The preview itself has its
 * own tests (TaskEmulator.test.tsx, ResponsivePreview); here it is a stub that
 * exposes the callbacks it receives.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Project } from "../../../../shared/types";
import { useAppEmulatorStore } from "../../../stores/app-emulator-store";
import { useDocintelVisualStore } from "../../../stores/docintel-visual-store";
import type { ResponsivePreview } from "../../app-emulator/ResponsivePreview";
import { TaskEmulator } from "../TaskEmulator";

type PreviewProps = ComponentProps<typeof ResponsivePreview>;

const h = vi.hoisted(() => ({
	preview: { current: null as null | Record<string, unknown> },
	start: vi.fn(),
	stop: vi.fn(),
}));

vi.mock("../../app-emulator/ResponsivePreview", () => ({
	ResponsivePreview: (props: Record<string, unknown>) => {
		h.preview.current = props;
		return <div data-testid="preview" data-refresh={String(props.refreshKey)} />;
	},
}));

vi.mock("../../../stores/app-emulator-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/app-emulator-store")>()),
	startAppEmulator: h.start,
	stopAppEmulator: h.stop,
}));

const project = { id: "p1", name: "Demo", path: "/repos/demo" } as Project;
const webConfig = {
	type: "web",
	framework: "vite",
	startCommand: "pnpm dev",
	port: 5173,
	isWeb: true,
	projectDir: "/repos/demo",
} as const;

const api = {
	getWorktreeStatus: vi.fn(),
	getAppEmulatorStatus: vi.fn(),
	getWorktreeDiff: vi.fn(),
	openExternal: vi.fn(),
	startPreviewPoint: vi.fn(),
	cancelPreviewPoint: vi.fn(),
	sendPreviewPoints: vi.fn(),
	discardPreviewPoint: vi.fn(),
};
const original = (globalThis as { electronAPI?: unknown }).electronAPI;
const initialEmulator = useAppEmulatorStore.getState();
const initialVisual = useDocintelVisualStore.getState();

function preview(): PreviewProps {
	return h.preview.current as unknown as PreviewProps;
}

function running(extra: Record<string, unknown> = {}) {
	useAppEmulatorStore.setState({
		phase: "running",
		url: "http://localhost:5173",
		config: { ...webConfig },
		...extra,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	h.preview.current = null;
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: false } });
	api.getAppEmulatorStatus.mockResolvedValue({ success: true, data: { running: false } });
	api.getWorktreeDiff.mockResolvedValue({ success: true, data: { files: [] } });
	api.openExternal.mockResolvedValue(undefined);
	h.start.mockResolvedValue(undefined);
	h.stop.mockResolvedValue(undefined);
});

afterEach(() => {
	useAppEmulatorStore.setState(initialEmulator, true);
	useDocintelVisualStore.setState(initialVisual, true);
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("TaskEmulator status from the main process", () => {
	it("takes over a server already running for the task, with or without its address", async () => {
		api.getAppEmulatorStatus.mockResolvedValueOnce({
			success: true,
			data: { running: true, url: "http://localhost:5173", config: { ...webConfig } },
		});
		const first = render(<TaskEmulator taskId="t1" project={project} />);
		expect(await screen.findByText("Running at http://localhost:5173")).toBeInTheDocument();
		expect(screen.getByTestId("preview")).toBeInTheDocument();
		first.unmount();

		useAppEmulatorStore.setState(initialEmulator, true);
		api.getAppEmulatorStatus.mockResolvedValueOnce({
			success: true,
			data: { running: true, config: { ...webConfig, isWeb: false, port: 0 } },
		});
		render(<TaskEmulator taskId="t1" project={project} />);
		expect(await screen.findByText("Running")).toBeInTheDocument();
		expect(screen.getByText("vite")).toBeInTheDocument();
		expect(screen.getByText("Application is running")).toBeInTheDocument();
	});

	it("waits for the address of a web server that is still starting", async () => {
		api.getAppEmulatorStatus.mockResolvedValueOnce({
			success: true,
			data: { running: true, config: { ...webConfig } },
		});
		render(<TaskEmulator taskId="t1" project={project} />);
		await waitFor(() => expect(useAppEmulatorStore.getState().config).not.toBeNull());
		expect(screen.getByText("Ready to start")).toBeInTheDocument();
	});

	it("keeps its own state when the status, worktree or diff cannot be read", async () => {
		api.getAppEmulatorStatus.mockResolvedValueOnce({ success: false });
		api.getWorktreeStatus.mockResolvedValueOnce({ success: false });
		api.getWorktreeDiff.mockResolvedValueOnce({ success: true, data: {} });
		const first = render(<TaskEmulator taskId="t1" project={project} />);
		await waitFor(() => expect(api.getWorktreeDiff).toHaveBeenCalled());
		expect(screen.getByText("Ready to start")).toBeInTheDocument();
		first.unmount();

		api.getAppEmulatorStatus.mockRejectedValueOnce(new Error("bridge"));
		api.getWorktreeStatus.mockRejectedValueOnce(new Error("bridge"));
		api.getWorktreeDiff.mockRejectedValueOnce(new Error("bridge"));
		render(<TaskEmulator taskId="t1" project={project} />);
		await waitFor(() => expect(api.getWorktreeDiff).toHaveBeenCalledTimes(2));
		expect(screen.getByText(/Ready to start/)).toBeInTheDocument();
		expect(screen.getByText(/\/repos\/demo/)).toBeInTheDocument();
	});

	it("drops answers that arrive after the tab closed", async () => {
		const answers: ((value: unknown) => void)[] = [];
		const later = () =>
			new Promise((resolve) => {
				answers.push(resolve);
			});
		api.getAppEmulatorStatus.mockReturnValueOnce(later());
		api.getWorktreeStatus.mockReturnValueOnce(later());
		api.getWorktreeDiff.mockReturnValueOnce(later());
		const { unmount } = render(<TaskEmulator taskId="t1" project={project} />);
		unmount();
		await act(async () => {
			for (const answer of answers) {
				answer({
					success: true,
					data: {
						running: true,
						url: "http://x",
						worktreePath: "/wt",
						files: [{ path: "a.ts" }],
					},
				});
			}
		});
		expect(useAppEmulatorStore.getState().phase).not.toBe("running");
	});
});

describe("TaskEmulator server buttons", () => {
	it("starts, restarts and stops the server of the task's folder", async () => {
		const { rerender } = render(<TaskEmulator taskId="t1" worktreePath="/wt/t1" />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Start Server" })));
		expect(h.start).toHaveBeenLastCalledWith("/wt/t1");

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart" })));
		expect(h.stop).toHaveBeenCalledTimes(1);
		expect(h.start).toHaveBeenLastCalledWith("/wt/t1");

		act(() => useAppEmulatorStore.setState({ phase: "starting" }));
		rerender(<TaskEmulator taskId="t1" worktreePath="/wt/t1" />);
		expect(screen.getByText("Starting development server...")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Restart" })).toBeDisabled();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Stop Server" })));
		expect(h.stop).toHaveBeenCalledTimes(2);
	});

	it("warns when the running server belongs to another project", () => {
		running({ config: { ...webConfig, projectDir: "/elsewhere" } });
		const { rerender } = render(<TaskEmulator taskId="t1" project={project} />);
		expect(
			screen.getByText(/running for another project|another project/i),
		).toBeInTheDocument();

		running({ config: { ...webConfig, projectDir: undefined } });
		rerender(<TaskEmulator taskId="t1" project={project} />);
		expect(screen.queryByText(/another project/i)).not.toBeInTheDocument();
	});

	it("reloads the preview and shows the server output under it", () => {
		running({ output: "", error: null });
		render(<TaskEmulator taskId="t1" project={project} />);
		expect(screen.getByTestId("preview")).toHaveAttribute("data-refresh", "0");
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(screen.getByTestId("preview")).toHaveAttribute("data-refresh", "1");
		expect(screen.getByText("No output yet")).toBeInTheDocument();
	});
});

describe("TaskEmulator open in browser", () => {
	it("opens the page the preview shows, or the server when the page is not an address", async () => {
		running();
		render(<TaskEmulator taskId="t1" project={project} />);
		act(() => preview().onNavigate?.("http://localhost:5173/cart", false));
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Open in Browser" })),
		);
		expect(api.openExternal).toHaveBeenLastCalledWith("http://localhost:5173/cart");
		expect(useAppEmulatorStore.getState().previewUrls.t1).toBeUndefined();

		act(() => preview().onNavigate?.("chrome-error://chromewebdata/", true));
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Open in Browser" })),
		);
		expect(api.openExternal).toHaveBeenLastCalledWith("http://localhost:5173");
	});

	it("does nothing when neither the page nor the server is an address", async () => {
		running({ url: "about:blank" });
		render(<TaskEmulator taskId="t1" project={project} />);
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Open in Browser" })),
		);
		expect(api.openExternal).not.toHaveBeenCalled();
	});

	it("says why the browser did not open, whatever was thrown", async () => {
		running();
		render(<TaskEmulator taskId="t1" project={project} />);
		api.openExternal.mockRejectedValueOnce("blocked");
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Open in Browser" })),
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Unable to open the external browser. You can open http://localhost:5173 manually. blocked",
		);
		// A new page in the preview clears the message.
		act(() => preview().onNavigate?.("http://localhost:5173/a", true));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});
});

describe("TaskEmulator captures", () => {
	it("keeps a screen for the review of the task, or says why it could not", async () => {
		const capture = vi.fn().mockResolvedValueOnce(true).mockImplementationOnce(async (taskId) => {
			useDocintelVisualStore.setState({
				byTask: { [taskId]: { error: "disk full" } as never },
			});
			return false;
		});
		useDocintelVisualStore.setState({ capture });
		running();
		render(<TaskEmulator taskId="t1" project={project} worktreePath="/repos/demo" specId="s1" />);

		await act(async () => preview().onCapture?.("data:image/png;base64,AA", "http://localhost:5173/"));
		expect(capture).toHaveBeenCalledWith(
			"t1",
			{ projectDir: "/repos/demo", specId: "s1" },
			{
				side: "task",
				image: "data:image/png;base64,AA",
				url: "http://localhost:5173/",
				platform: "web",
				source: "emulator",
			},
		);
		expect(screen.getByRole("status")).toHaveTextContent("Captured for the review (task)");

		await act(async () => preview().onCapture?.("img", "http://localhost:5173/"));
		expect(screen.getByRole("status")).toHaveTextContent(
			"The capture could not be saved: disk full",
		);
	});

	it("says a capture failed even without a reason", async () => {
		useDocintelVisualStore.setState({ capture: vi.fn().mockResolvedValue(false) });
		running();
		render(<TaskEmulator taskId="t1" project={project} specId="s1" />);
		await act(async () => preview().onCapture?.("img", "http://localhost:5173/"));
		expect(screen.getByRole("status")).toHaveTextContent("The capture could not be saved:");
	});

	it("offers neither capture nor pointing without a project, and no capture without a spec", () => {
		running();
		const { rerender } = render(<TaskEmulator taskId="t1" worktreePath="/repos/demo" />);
		expect(preview().onCapture).toBeUndefined();
		expect(preview().onPoint).toBeUndefined();
		rerender(<TaskEmulator taskId="t1" project={project} />);
		expect(preview().onCapture).toBeUndefined();
		expect(preview().onPoint).toBeDefined();
	});
});

describe("TaskEmulator pointed elements", () => {
	const element = (id: string, selector: string) => ({
		id,
		selector,
		text: "",
		candidates: [],
		image: null,
	});

	it("collects pointed elements, edits and removes them, and sends the rest", async () => {
		api.startPreviewPoint
			.mockResolvedValueOnce({ success: true, data: element("a", "button.pay") })
			.mockResolvedValueOnce({ success: true, data: element("b", "h1.title") })
			.mockResolvedValueOnce({ success: true });
		api.sendPreviewPoints.mockResolvedValueOnce({ success: false });
		running();
		render(<TaskEmulator taskId="t1" project={project} />);
		await act(async () => preview().onPoint?.(7));
		await act(async () => preview().onPoint?.(7));
		// A pick the user abandoned brings nothing back.
		await act(async () => preview().onPoint?.(7));
		expect(api.startPreviewPoint).toHaveBeenCalledWith("t1", 7);

		fireEvent.change(screen.getByLabelText("What to change about button.pay"), {
			target: { value: "red" },
		});
		fireEvent.change(screen.getByLabelText("What to change about h1.title"), {
			target: { value: "bigger" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Remove h1.title" }));
		expect(api.discardPreviewPoint).toHaveBeenCalledWith("t1", "b");
		expect(screen.getByLabelText("What to change about button.pay")).toHaveValue("red");

		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Send to the agent" })),
		);
		expect(api.sendPreviewPoints).toHaveBeenCalledWith("t1", [{ elementId: "a", text: "red" }]);
		expect(screen.getByText("The element could not be pointed.")).toBeInTheDocument();
		expect(screen.getByText("button.pay")).toBeInTheDocument();
	});

	it("says why an element could not be pointed, and stops a pick on request", async () => {
		api.startPreviewPoint.mockResolvedValueOnce({ success: false, error: "devtools_open" });
		running();
		render(<TaskEmulator taskId="t1" project={project} />);
		await act(async () => preview().onPoint?.(3));
		expect(
			screen.getByText("Close the preview's DevTools first: they hold the page."),
		).toBeInTheDocument();
		preview().onCancelPoint?.(3);
		expect(api.cancelPreviewPoint).toHaveBeenCalledWith(3);
	});
});
