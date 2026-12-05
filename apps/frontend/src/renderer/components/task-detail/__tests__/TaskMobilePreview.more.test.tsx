/**
 * @vitest-environment jsdom
 *
 * The mobile tab's controls: the worktree it builds from, the run, stop and
 * capture buttons, the frame sent to the visual review, and what it says about
 * the phase, the devices and the plan.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Project } from "../../../../shared/types";
import type { MobileDevice, MobilePlan } from "../../../../shared/types/mobile";
import { useDocintelVisualStore } from "../../../stores/docintel-visual-store";
import { useMobileStore } from "../../../stores/mobile-store";
import { pick, selects } from "../../settings/__tests__/select-stub";
import { deviceLabel, TaskMobilePreview } from "../TaskMobilePreview";

const h = vi.hoisted(() => ({
	detect: vi.fn(),
	launch: vi.fn(),
	refresh: vi.fn(),
	stop: vi.fn(),
}));

vi.mock("../../ui/select", () => import("../../settings/__tests__/select-stub"));
vi.mock("../../../stores/mobile-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/mobile-store")>()),
	detectMobileProject: h.detect,
	launchMobileApp: h.launch,
	refreshMobileScreenshot: h.refresh,
	stopMobileSession: h.stop,
}));

const project = { id: "p1", name: "Demo", path: "/repos/demo" } as Project;

const pixel: MobileDevice = {
	id: "emulator-5554",
	name: "Pixel 8",
	platform: "android",
	kind: "emulator",
	state: "device",
	runtime: "API 35",
	isBooted: true,
} as MobileDevice;
const tablet = { ...pixel, id: "emulator-5556", name: "Pixel Tablet", runtime: "", isBooted: false };

function plan(extra: Partial<MobilePlan> = {}): MobilePlan {
	return {
		success: true,
		isMobile: true,
		stack: {
			framework: "flutter",
			platforms: ["android"],
			projectDir: "/repos/demo",
			evidence: [],
			notes: "",
			isCrossPlatform: false,
			commands: {},
		},
		platforms: { android: { platform: "android", ok: true, blocker: "", checks: [] } },
		devices: [pixel, tablet],
		...extra,
	} as MobilePlan;
}

const api = { getWorktreeStatus: vi.fn() };
const original = (globalThis as { electronAPI?: unknown }).electronAPI;
const initialMobile = useMobileStore.getState();
const initialVisual = useDocintelVisualStore.getState();

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.getWorktreeStatus.mockResolvedValue({ success: true, data: {} });
	h.detect.mockResolvedValue(undefined);
	h.launch.mockResolvedValue(undefined);
	h.refresh.mockResolvedValue(undefined);
	h.stop.mockResolvedValue(undefined);
	useMobileStore.getState().reset();
});

afterEach(() => {
	useMobileStore.setState(initialMobile, true);
	useDocintelVisualStore.setState(initialVisual, true);
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

function ready(extra: Record<string, unknown> = {}) {
	useMobileStore.setState({
		plan: plan(),
		platform: "android",
		device: pixel,
		phase: "idle",
		...extra,
	});
}

describe("TaskMobilePreview folder", () => {
	it("builds from the task's worktree once the main process names it", async () => {
		api.getWorktreeStatus.mockResolvedValueOnce({
			success: true,
			data: { worktreePath: "/wt/t1" },
		});
		render(<TaskMobilePreview taskId="t1" project={project} />);
		await waitFor(() => expect(h.detect).toHaveBeenLastCalledWith("/wt/t1"));
	});

	it("stays on the project when the worktree is gone, or answers late", async () => {
		api.getWorktreeStatus.mockRejectedValueOnce(new Error("cleaned"));
		const first = render(<TaskMobilePreview taskId="t1" project={project} />);
		await waitFor(() => expect(api.getWorktreeStatus).toHaveBeenCalled());
		expect(h.detect).toHaveBeenCalledWith("/repos/demo");
		first.unmount();

		let answer: (value: unknown) => void = () => undefined;
		api.getWorktreeStatus.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const second = render(<TaskMobilePreview taskId="t1" project={project} />);
		second.unmount();
		await act(async () => answer({ success: true, data: { worktreePath: "/wt/late" } }));
		expect(h.detect).not.toHaveBeenCalledWith("/wt/late");
	});

	it("says there is nothing to build without a folder", () => {
		render(<TaskMobilePreview taskId="t1" />);
		expect(screen.getByText("No project directory")).toBeInTheDocument();
	});

	it("explains a project that is not a mobile one, with or without a reason", () => {
		useMobileStore.setState({ plan: { success: true, isMobile: false } as MobilePlan });
		render(<TaskMobilePreview taskId="t1" project={project} />);
		expect(screen.getByText("Not a mobile project")).toBeInTheDocument();
		expect(screen.getByText(/No Android, Apple, Flutter/)).toBeInTheDocument();
	});
});

describe("TaskMobilePreview run controls", () => {
	it("runs on the picked device, refreshes the list and labels each device", async () => {
		ready();
		render(<TaskMobilePreview taskId="t1" project={project} />);
		const [device] = selects(document.body);
		expect(device).toHaveAttribute("data-value", "emulator-5554");
		expect(screen.getByText("Pixel 8 · API 35 · booted")).toBeInTheDocument();
		expect(screen.getByText("Pixel Tablet")).toBeInTheDocument();
		act(() => pick(device, "emulator-5556"));
		expect(useMobileStore.getState().device?.id).toBe("emulator-5556");

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Run on device" })));
		expect(h.launch).toHaveBeenCalledWith("/repos/demo");
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Refresh devices" })),
		);
		expect(h.detect).toHaveBeenLastCalledWith("/repos/demo");
		expect(screen.getByRole("button", { name: "Capture frame" })).toBeDisabled();
	});

	it("spins while building, then stops and captures a running app", () => {
		ready({ phase: "building" });
		const { rerender } = render(<TaskMobilePreview taskId="t1" project={project} />);
		expect(screen.getByText("Building")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Run on device" })).toBeDisabled();
		expect(document.querySelector(".animate-spin")).not.toBeNull();

		act(() =>
			useMobileStore.setState({
				phase: "running",
				status: "App launched",
				error: "a warning from adb",
				output: "I/flutter: hello",
				screenshot: "data:image/png;base64,AA",
			}),
		);
		rerender(<TaskMobilePreview taskId="t1" project={project} />);
		expect(screen.getByText("App launched")).toBeInTheDocument();
		expect(screen.getByText("a warning from adb")).toBeInTheDocument();
		expect(screen.getByText("I/flutter: hello")).toBeInTheDocument();
		expect(screen.getByRole("img", { name: "Screenshot captured from the device" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Capture frame" }));
		expect(h.refresh).toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(h.stop).toHaveBeenCalled();
	});

	it("switches platform and says why one has no device", () => {
		ready({
			plan: plan({
				stack: { ...plan().stack, platforms: ["android", "ios"] } as MobilePlan["stack"],
				platforms: {
					android: { platform: "android", ok: true, blocker: "", checks: [] },
					ios: { platform: "ios", ok: false, blocker: "macOS only", checks: [] },
				},
				unavailable: { ios: "no simulator here" },
			}),
		});
		render(<TaskMobilePreview taskId="t1" project={project} />);
		fireEvent.click(screen.getByRole("button", { name: "Apple (iOS)" }));
		expect(useMobileStore.getState().platform).toBe("ios");
		expect(screen.getByText("no simulator here")).toBeInTheDocument();
		expect(screen.getByText("macOS only")).toBeInTheDocument();
	});
});

describe("TaskMobilePreview visual review", () => {
	it("keeps the device frame for the review, or says why it could not", async () => {
		const capture = vi
			.fn()
			.mockResolvedValueOnce(true)
			.mockImplementationOnce(async (taskId: string) => {
				useDocintelVisualStore.setState({
					byTask: { [taskId]: { error: "no space" } as never },
				});
				return false;
			})
			.mockResolvedValueOnce(false);
		useDocintelVisualStore.setState({ capture });
		ready({ phase: "running", screenshot: "data:image/png;base64,AA" });
		render(<TaskMobilePreview taskId="t1" project={project} specId="s1" />);
		const send = screen.getByRole("button", { name: "Send to visual review" });

		await act(async () => fireEvent.click(send));
		expect(capture).toHaveBeenCalledWith(
			"t1",
			{ projectDir: "/repos/demo", specId: "s1" },
			{
				side: "base",
				image: "data:image/png;base64,AA",
				platform: "android",
				source: "device-runner",
			},
		);
		expect(screen.getByRole("status")).toHaveTextContent("Frame kept for the visual review");

		await act(async () => fireEvent.click(send));
		expect(screen.getByRole("status")).toHaveTextContent(
			"The frame could not be kept: no space",
		);
		useDocintelVisualStore.setState({ byTask: {} });
		await act(async () => fireEvent.click(send));
		expect(screen.getByRole("status")).toHaveTextContent("The frame could not be kept:");
	});

	it("names the task's side when the frame comes from its worktree", async () => {
		const capture = vi.fn().mockResolvedValue(true);
		useDocintelVisualStore.setState({ capture });
		ready({ phase: "running", screenshot: "img" });
		render(
			<TaskMobilePreview taskId="t1" project={project} specId="s1" worktreePath="/wt/t1" />,
		);
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Send to visual review" })),
		);
		expect(capture.mock.calls[0][2]).toMatchObject({ side: "task" });
	});

	it("cannot send before there is a frame", () => {
		ready();
		render(<TaskMobilePreview taskId="t1" project={project} specId="s1" />);
		expect(screen.getByRole("button", { name: "Send to visual review" })).toBeDisabled();
	});
});

describe("deviceLabel", () => {
	it("joins the name, the runtime and the booted mark when there are some", () => {
		expect(deviceLabel(tablet, "booted")).toBe("Pixel Tablet");
		expect(deviceLabel(pixel, "on")).toBe("Pixel 8 · API 35 · on");
	});
});
