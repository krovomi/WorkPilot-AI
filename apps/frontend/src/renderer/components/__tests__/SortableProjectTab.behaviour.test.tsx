/**
 * @vitest-environment jsdom
 */
/**
 * A project tab's behaviour: renamed in place by a double click (Enter or
 * leaving the field keeps the name, Escape drops it), its tooltip with the
 * shortcut for the modifier of the platform, and a project whose folder is
 * gone, offered to be re-pointed or removed.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { Project } from "../../../shared/types";
import { SortableProjectTab } from "../SortableProjectTab";
import { TooltipProvider } from "../ui/tooltip";

const sortable = vi.hoisted(() => ({ isDragging: false }));
vi.mock("@dnd-kit/sortable", () => ({
	useSortable: () => ({
		attributes: {},
		listeners: {},
		setNodeRef: () => undefined,
		transform: null,
		transition: undefined,
		isDragging: sortable.isDragging,
	}),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`common:projectTab.${key}`, options);
const PROJECT = { id: "p1", name: "Shop", path: "/work/shop" } as Project;
const props = { onSelect: vi.fn(), onClose: vi.fn(), onRename: vi.fn(), onRepath: vi.fn() };

function renderTab(extra: Partial<React.ComponentProps<typeof SortableProjectTab>> = {}) {
	return render(
		<TooltipProvider>
			<SortableProjectTab project={PROJECT} isActive canClose tabIndex={0} {...props} {...extra} />
		</TooltipProvider>,
	);
}

const tab = () => screen.getByRole("button", { name: tr("selectTab", { projectName: "Shop" }) });
const field = () => screen.getByRole("textbox", { name: tr("renameAriaLabel") }) as HTMLInputElement;

function startRename() {
	fireEvent.doubleClick(tab());
	act(() => vi.runOnlyPendingTimers());
}

beforeEach(() => {
	vi.clearAllMocks();
	sortable.isDragging = false;
	vi.useFakeTimers({ shouldAdvanceTime: true });
	act(() => {
		void i18n.changeLanguage("en");
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("renaming a project in place", () => {
	it("opens the name selected and keeps a new name on Enter", () => {
		renderTab();
		startRename();

		expect(field().value).toBe("Shop");
		expect(field().selectionStart).toBe(0);
		expect(field().selectionEnd).toBe(4);
		fireEvent.change(field(), { target: { value: "  Shop v2 " } });
		fireEvent.keyDown(field(), { key: "Enter" });

		expect(props.onRename).toHaveBeenCalledTimes(1);
		expect(props.onRename).toHaveBeenCalledWith("p1", "Shop v2");
		expect(screen.queryByRole("textbox")).toBeNull();
		expect(props.onSelect).not.toHaveBeenCalled();
	});

	it("keeps the new name when the field is left", () => {
		renderTab();
		startRename();
		fireEvent.change(field(), { target: { value: "Store" } });
		fireEvent.blur(field());

		expect(props.onRename).toHaveBeenCalledWith("p1", "Store");
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("drops the change on Escape, and does not rename again as the field goes", () => {
		renderTab();
		startRename();
		fireEvent.change(field(), { target: { value: "Store" } });
		const input = field();
		fireEvent.keyDown(input, { key: "Escape" });
		fireEvent.blur(input);

		expect(props.onRename).not.toHaveBeenCalled();
		expect(tab()).toBeTruthy();
	});

	it("does not rename to an empty or unchanged name, and lets other keys type", () => {
		renderTab();
		startRename();
		fireEvent.keyDown(field(), { key: "a" });
		expect(field()).toBeTruthy();
		fireEvent.change(field(), { target: { value: "   " } });
		fireEvent.keyDown(field(), { key: "Enter" });

		startRename();
		fireEvent.keyDown(field(), { key: "Enter" });

		expect(props.onRename).not.toHaveBeenCalled();
	});

	it("renames once when Enter and leaving the field come together", () => {
		renderTab();
		startRename();
		const input = field();
		fireEvent.change(input, { target: { value: "Store" } });
		act(() => {
			fireEvent.keyDown(input, { key: "Enter" });
			fireEvent.blur(input);
		});

		expect(props.onRename).toHaveBeenCalledTimes(1);
	});

	it("cannot be renamed without a rename handler", () => {
		renderTab({ onRename: undefined });
		fireEvent.doubleClick(tab());
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("frames an inactive tab being renamed as inactive", () => {
		renderTab({ isActive: false });
		startRename();
		expect(field().parentElement?.className).toContain("bg-muted/30");
	});
});

describe("dragging and closing", () => {
	it("lifts the tab above the others while it is dragged", () => {
		sortable.isDragging = true;
		const { container } = renderTab();
		const root = container.querySelector("[data-project-id='p1']") as HTMLElement;

		expect(root.style.zIndex).toBe("50");
		expect(root.className).toContain("opacity-60");
	});

	it("closes from its cross", () => {
		renderTab();
		fireEvent.click(screen.getByRole("button", { name: tr("closeTabAriaLabel") }));
		expect(props.onClose).toHaveBeenCalledTimes(1);
		expect(props.onSelect).not.toHaveBeenCalled();
	});
});

describe("the tab's tooltip", () => {
	it("names the project with its shortcut", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab({ tabIndex: 2 });

		await user.hover(tab());
		act(() => vi.advanceTimersByTime(300));
		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip.textContent).toBe("ShopCtrl+3");

	});

	it("gives the close button its shortcut", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab();

		await user.hover(screen.getByRole("button", { name: tr("closeTabAriaLabel") }));
		act(() => vi.advanceTimersByTime(300));
		expect((await screen.findByRole("tooltip")).textContent).toBe(`${tr("closeTab")}Ctrl+W`);
	});

	it("gives no shortcut past the ninth tab", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab({ tabIndex: 9 });

		await user.hover(tab());
		act(() => vi.advanceTimersByTime(300));
		expect((await screen.findByRole("tooltip")).textContent).toBe("Shop");
	});
});

describe("a project whose folder is gone", () => {
	it("is struck through, and its tooltip says where the folder was", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab({ isMissing: true });

		expect(screen.getByText("Shop").className).toContain("line-through");
		await user.hover(tab());
		act(() => vi.advanceTimersByTime(300));
		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip.textContent).toContain(tr("missingPathTitle"));
		expect(tooltip.textContent).toContain("/work/shop");
	});

	it("offers to re-point the project, without selecting the tab", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab({ isMissing: true });

		await user.click(screen.getByRole("button", { name: tr("missingPathFix") }));
		expect(props.onSelect).not.toHaveBeenCalled();
		expect(screen.getByText(tr("missingPathDescription"))).toBeTruthy();
		await user.click(screen.getByRole("button", { name: tr("missingPathFixAction") }));

		expect(props.onRepath).toHaveBeenCalledWith("p1");
		expect(screen.queryByText(tr("missingPathDescription"))).toBeNull();
	});

	it("offers to remove it when the tab can close", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		renderTab({ isMissing: true });

		await user.click(screen.getByRole("button", { name: tr("missingPathFix") }));
		await user.click(screen.getByRole("button", { name: tr("missingPathRemove") }));

		expect(props.onClose).toHaveBeenCalledTimes(1);
		expect(screen.queryByText(tr("missingPathDescription"))).toBeNull();
	});

	it("offers only to re-point a tab that cannot close, and nothing without a re-point handler", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { unmount } = renderTab({ isMissing: true, canClose: false });

		await user.click(screen.getByRole("button", { name: tr("missingPathFix") }));
		expect(screen.queryByRole("button", { name: tr("missingPathRemove") })).toBeNull();
		unmount();

		renderTab({ isMissing: true, onRepath: undefined });
		expect(screen.queryByRole("button", { name: tr("missingPathFix") })).toBeNull();
	});
});

describe("the modifier shown for the platform", () => {
	async function shortcutWith(navigatorFields: Record<string, unknown>) {
		cleanup();
		vi.resetModules();
		const saved = Object.fromEntries(
			Object.keys(navigatorFields).map((key) => [key, Object.getOwnPropertyDescriptor(navigator, key)]),
		);
		for (const [key, value] of Object.entries(navigatorFields)) {
			Object.defineProperty(navigator, key, { value, configurable: true });
		}
		try {
			const { SortableProjectTab: Tab } = await import("../SortableProjectTab");
			const { TooltipProvider: Provider } = await import("../ui/tooltip");
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			render(
				<Provider>
					<Tab project={PROJECT} isActive={false} canClose={false} tabIndex={0} onSelect={vi.fn()} onClose={vi.fn()} />
				</Provider>,
			);
			await user.hover(screen.getByRole("button"));
			act(() => vi.advanceTimersByTime(300));
			return (await screen.findByRole("tooltip")).textContent;
		} finally {
			for (const [key, descriptor] of Object.entries(saved)) {
				if (descriptor) Object.defineProperty(navigator, key, descriptor);
				else delete (navigator as unknown as Record<string, unknown>)[key];
			}
		}
	}

	it("reads the platform from the client hints first", async () => {
		expect(await shortcutWith({ userAgentData: { platform: "macOS" } })).toContain("⌘1");
	});

	it("falls back to the user agent when the hints give no platform", async () => {
		expect(
			await shortcutWith({ userAgentData: { platform: "" }, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" }),
		).toContain("⌘1");
		expect(await shortcutWith({ userAgentData: null, userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toContain(
			"Ctrl+1",
		);
	});
});
