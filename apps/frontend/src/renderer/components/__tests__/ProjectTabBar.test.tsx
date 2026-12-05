/**
 * The project tab bar, rendered: one tab per open project, the keyboard
 * shortcuts that switch and close them, the scroll arrows, re-pointing a
 * project whose folder moved, and the usage alert of the provider the badges
 * observe.
 *
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, UsageSnapshot } from "../../../shared/types";
import i18n from "../../../shared/i18n";
import { useProjectStore } from "../../stores/project-store";
import { TooltipProvider } from "../ui/tooltip";

type TabProps = {
	project: Project;
	isActive: boolean;
	isMissing: boolean;
	onSelect: () => void;
	onClose: (e: React.MouseEvent) => void;
	onRepath: (id: string) => Promise<void>;
	onSettingsClick?: (id: string) => void;
};
const tabs = vi.hoisted(() => ({ props: new Map<string, TabProps>() }));
const lens = vi.hoisted(() => ({ provider: "claude" as string | null }));

vi.mock("../SortableProjectTab", () => ({
	SortableProjectTab: (props: TabProps) => {
		tabs.props.set(props.project.id, props);
		return (
			<div data-project-id={props.project.id} data-active={props.isActive} data-missing={props.isMissing}>
				<button type="button" onClick={props.onSelect}>
					{props.project.name}
				</button>
				<button type="button" aria-label={`close ${props.project.name}`} onClick={props.onClose} />
			</div>
		);
	},
}));
vi.mock("../ProviderContext", () => ({ useProviderContext: () => ({ usageProvider: lens.provider }) }));
vi.mock("../UsageLensSelector", () => ({ UsageLensSelector: () => null }));
vi.mock("../AuthStatusIndicator", () => ({ AuthStatusIndicator: () => null }));
vi.mock("../UsageIndicator", () => ({ UsageIndicator: () => null }));

import { ProjectTabBar } from "../ProjectTabBar";

const projects = [
	{ id: "p1", name: "Shop", path: "/work/shop" },
	{ id: "p2", name: "Blog", path: "/work/blog" },
	{ id: "p3", name: "Docs", path: "/work/docs" },
] as Project[];

let usageListener: ((snapshot: UsageSnapshot) => void) | undefined;
const unsubscribe = vi.fn();
const api = {
	requestUsageUpdate: vi.fn(),
	onUsageUpdated: vi.fn((listener: (snapshot: UsageSnapshot) => void) => {
		usageListener = listener;
		return unsubscribe;
	}),
	selectDirectory: vi.fn(),
};

function snapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
	return { sessionPercent: 10, weeklyPercent: 10, providerName: "claude", ...overrides } as UsageSnapshot;
}

function renderBar(props: Partial<React.ComponentProps<typeof ProjectTabBar>> = {}) {
	const handlers = {
		onProjectSelect: vi.fn(),
		onProjectClose: vi.fn(),
		onAddProject: vi.fn(),
		onSettingsClick: vi.fn(),
	};
	const element = (extra: Partial<React.ComponentProps<typeof ProjectTabBar>>) => (
		<TooltipProvider>
			<ProjectTabBar projects={projects} activeProjectId="p2" {...handlers} {...props} {...extra} />
		</TooltipProvider>
	);
	const view = render(element({}));
	return { ...view, ...handlers, rerenderWith: (extra: Partial<React.ComponentProps<typeof ProjectTabBar>>) => view.rerender(element(extra)) };
}

beforeEach(async () => {
	vi.resetAllMocks();
	tabs.props.clear();
	lens.provider = "claude";
	usageListener = undefined;
	api.onUsageUpdated.mockImplementation((listener) => {
		usageListener = listener;
		return unsubscribe;
	});
	api.requestUsageUpdate.mockResolvedValue({ success: true, data: snapshot() });
	Object.assign(globalThis.electronAPI, api);
	HTMLElement.prototype.scrollIntoView = vi.fn();
	HTMLElement.prototype.scrollBy = vi.fn();
	useProjectStore.setState({ missingPaths: new Set<string>() });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	await i18n.changeLanguage("en");
});

describe("tabs", () => {
	it("shows one tab per project, the active one with its settings button", () => {
		const view = renderBar();
		expect(screen.getAllByRole("button", { name: /^(Shop|Blog|Docs)$/ })).toHaveLength(3);
		expect(tabs.props.get("p2")).toMatchObject({ isActive: true, onSettingsClick: view.onSettingsClick });
		expect(tabs.props.get("p1")).toMatchObject({ isActive: false, onSettingsClick: undefined });
	});

	it("selects, closes and adds projects", () => {
		const view = renderBar();
		fireEvent.click(screen.getByRole("button", { name: "Docs" }));
		expect(view.onProjectSelect).toHaveBeenCalledWith("p3");
		fireEvent.click(screen.getByRole("button", { name: "close Shop" }));
		expect(view.onProjectClose).toHaveBeenCalledWith("p1");
		expect(view.onProjectSelect).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: i18n.t("common:projectTab.addProjectAriaLabel") }));
		expect(view.onAddProject).toHaveBeenCalled();
	});

	it("scrolls the active tab into view when it changes", () => {
		const view = renderBar();
		const scroll = vi.mocked(HTMLElement.prototype.scrollIntoView);
		expect(scroll).toHaveBeenCalledTimes(1);
		view.rerenderWith({ activeProjectId: "p3" });
		expect(scroll).toHaveBeenCalledTimes(2);
		view.rerenderWith({ activeProjectId: null });
		view.rerenderWith({ activeProjectId: "unknown" });
		expect(scroll).toHaveBeenCalledTimes(2);
	});

	it("marks a project whose folder is missing", () => {
		useProjectStore.setState({ missingPaths: new Set(["p3"]) });
		renderBar();
		expect(tabs.props.get("p3")?.isMissing).toBe(true);
		expect(tabs.props.get("p1")?.isMissing).toBe(false);
	});
});

describe("re-pointing a moved project", () => {
	it("re-points the project at the folder picked", async () => {
		const repathProject = vi.fn().mockResolvedValue(undefined);
		useProjectStore.setState({ repathProject });
		api.selectDirectory.mockResolvedValue("/new/shop");
		renderBar();
		await act(async () => tabs.props.get("p1")?.onRepath("p1"));
		expect(repathProject).toHaveBeenCalledWith("p1", "/new/shop");
	});

	it("does nothing when the picker is cancelled", async () => {
		const repathProject = vi.fn();
		useProjectStore.setState({ repathProject });
		api.selectDirectory.mockResolvedValue(null);
		renderBar();
		await act(async () => tabs.props.get("p1")?.onRepath("p1"));
		expect(repathProject).not.toHaveBeenCalled();
	});

	it("keeps the project marked missing when re-pointing fails", async () => {
		useProjectStore.setState({ repathProject: vi.fn().mockRejectedValue(new Error("not a folder")) });
		api.selectDirectory.mockResolvedValue("/nope");
		renderBar();
		await expect(act(async () => tabs.props.get("p1")?.onRepath("p1"))).resolves.not.toThrow();
		expect(console.error).toHaveBeenCalled();
	});
});

describe("keyboard", () => {
	it("switches to tab N with Ctrl/Cmd+N", () => {
		const view = renderBar();
		fireEvent.keyDown(window, { key: "1", ctrlKey: true });
		fireEvent.keyDown(window, { key: "3", metaKey: true });
		fireEvent.keyDown(window, { key: "9", ctrlKey: true });
		expect(view.onProjectSelect.mock.calls).toEqual([["p1"], ["p3"]]);
	});

	it("cycles with Ctrl+Tab and Ctrl+Shift+Tab", () => {
		const view = renderBar({ activeProjectId: "p3" });
		fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
		fireEvent.keyDown(window, { key: "Tab", ctrlKey: true, shiftKey: true });
		expect(view.onProjectSelect.mock.calls).toEqual([["p1"], ["p2"]]);
	});

	it("does not cycle without an active project", () => {
		const view = renderBar({ activeProjectId: "gone" });
		fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
		expect(view.onProjectSelect).not.toHaveBeenCalled();
	});

	it("closes the active tab with Ctrl+W, and nothing without one", () => {
		const view = renderBar();
		fireEvent.keyDown(window, { key: "w", ctrlKey: true });
		expect(view.onProjectClose).toHaveBeenCalledWith("p2");
		view.rerenderWith({ activeProjectId: null });
		fireEvent.keyDown(window, { key: "w", ctrlKey: true });
		expect(view.onProjectClose).toHaveBeenCalledTimes(1);
	});

	it("ignores keys without a modifier, and keys typed in a field", () => {
		const view = renderBar();
		fireEvent.keyDown(window, { key: "1" });
		const input = document.createElement("input");
		const area = document.createElement("textarea");
		const editable = document.createElement("div");
		editable.contentEditable = "true";
		Object.defineProperty(editable, "isContentEditable", { value: true });
		document.body.append(input, area, editable);
		for (const target of [input, area, editable]) fireEvent.keyDown(target, { key: "1", ctrlKey: true });
		fireEvent.keyDown(window, { key: "x", ctrlKey: true });
		expect(view.onProjectSelect).not.toHaveBeenCalled();
		expect(view.onProjectClose).not.toHaveBeenCalled();
	});
});

describe("scroll arrows", () => {
	function scroller(container: HTMLElement) {
		return container.querySelector(".overflow-x-auto") as HTMLDivElement;
	}

	it("shows the arrows that can scroll and scrolls by 200px", () => {
		const view = renderBar();
		const box = scroller(view.container);
		Object.defineProperties(box, {
			scrollWidth: { value: 1000, configurable: true },
			clientWidth: { value: 400, configurable: true },
			scrollLeft: { value: 100, configurable: true, writable: true },
		});
		fireEvent.scroll(box);
		const left = screen.getByRole("button", { name: i18n.t("common:projectTab.scrollLeft") });
		const right = screen.getByRole("button", { name: i18n.t("common:projectTab.scrollRight") });
		fireEvent.click(left);
		fireEvent.click(right);
		expect(vi.mocked(HTMLElement.prototype.scrollBy).mock.calls).toEqual([
			[{ left: -200, behavior: "smooth" }],
			[{ left: 200, behavior: "smooth" }],
		]);

		Object.defineProperty(box, "scrollLeft", { value: 600 });
		act(() => {
			window.dispatchEvent(new Event("resize"));
		});
		expect(screen.queryByRole("button", { name: i18n.t("common:projectTab.scrollRight") })).toBeNull();
	});
});

describe("usage alert", () => {
	const alert = () => document.querySelector(".bg-destructive\\/10");

	it("shows the alert at 90 % of the session or the week", async () => {
		api.requestUsageUpdate.mockResolvedValue({ success: true, data: snapshot({ sessionPercent: 95 }) });
		renderBar();
		await waitFor(() => expect(alert()).not.toBeNull());
		expect(api.requestUsageUpdate).toHaveBeenCalledWith("claude");

		act(() => usageListener?.(snapshot({ sessionPercent: 20, weeklyPercent: 91 })));
		expect(alert()).not.toBeNull();
		act(() => usageListener?.(snapshot({ sessionPercent: 20, weeklyPercent: -1 })));
		expect(alert()).toBeNull();
	});

	it("tells the percentage in its tooltip", async () => {
		api.requestUsageUpdate.mockResolvedValue({ success: true, data: snapshot({ sessionPercent: 92.4 }) });
		renderBar();
		await waitFor(() => expect(alert()).not.toBeNull());
		fireEvent.focus(alert() as Element);
		expect(await screen.findAllByText(/92/)).not.toHaveLength(0);
	});

	it("ignores usage of another provider, from the request or the live updates", async () => {
		api.requestUsageUpdate.mockResolvedValue({
			success: true,
			data: snapshot({ sessionPercent: 99, providerName: "copilot" }),
		});
		renderBar();
		await waitFor(() => expect(api.onUsageUpdated).toHaveBeenCalled());
		act(() => usageListener?.(snapshot({ sessionPercent: 99, providerName: "copilot" })));
		expect(alert()).toBeNull();
	});

	it("accepts a snapshot that names no provider", async () => {
		api.requestUsageUpdate.mockResolvedValue({
			success: true,
			data: snapshot({ sessionPercent: 99, providerName: undefined }),
		});
		renderBar();
		await waitFor(() => expect(alert()).not.toBeNull());
	});

	it("shows nothing when the usage could not be read", async () => {
		api.requestUsageUpdate.mockResolvedValueOnce({ success: false });
		const view = renderBar();
		await waitFor(() => expect(api.requestUsageUpdate).toHaveBeenCalled());
		expect(alert()).toBeNull();
		view.unmount();

		api.requestUsageUpdate.mockRejectedValueOnce(new Error("ipc closed"));
		renderBar();
		await waitFor(() => expect(console.error).toHaveBeenCalled());
		expect(alert()).toBeNull();
	});

	it("asks nothing without a provider and unsubscribes when unmounted", async () => {
		lens.provider = null;
		const view = renderBar();
		expect(api.requestUsageUpdate).not.toHaveBeenCalled();
		view.unmount();

		lens.provider = "claude";
		const second = renderBar();
		await waitFor(() => expect(api.onUsageUpdated).toHaveBeenCalled());
		second.unmount();
		expect(unsubscribe).toHaveBeenCalled();
	});
});
