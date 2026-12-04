/**
 * Driving the palette: the arrows move the selection, Enter or a click runs
 * the command once the palette has closed, typing selects the first result
 * again, and Escape or a click outside closes it. Every command offered does
 * something.
 *
 * @vitest-environment jsdom
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import { useViewUsageStore } from "../../stores/view-usage-store";
import { CommandPalette } from "../CommandPalette";
import { useNavIndexStore } from "../sidebar/nav-index";

const tr = (key: string) => i18n.t(`common:commandPalette.${key}`);
const props = {
	onOpenChange: vi.fn(),
	onNavigate: vi.fn(),
	onNewTask: vi.fn(),
	onOpenSettings: vi.fn(),
	onOpenSettingsSection: vi.fn(),
};

function show(extra: Partial<Parameters<typeof CommandPalette>[0]> = {}) {
	return render(<CommandPalette open {...props} {...extra} />);
}

const input = () => screen.getByRole("textbox");
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const press = (key: string) => fireEvent.keyDown(input(), { key });
const items = () => Array.from(document.querySelectorAll<HTMLElement>("[data-command-item]"));
const selected = () => items().find((item) => item.classList.contains("bg-accent"))?.textContent ?? "";
const label = (id: string) => i18n.t(`common:commandPalette.commands.${id}.label`);

async function nextFrame() {
	await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

beforeEach(async () => {
	await i18n.changeLanguage("en");
	for (const fn of Object.values(props)) fn.mockReset();
	useNavIndexStore.setState({ entries: [] });
	useViewUsageStore.setState({ usage: {} });
	HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("CommandPalette behaviour", () => {
	it("shows nothing while closed", () => {
		const { container } = render(<CommandPalette open={false} {...props} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("moves the selection with the arrows, within the list", () => {
		show();
		const first = items()[0].textContent;
		press("ArrowUp");
		expect(selected()).toBe(first);
		press("ArrowDown");
		expect(selected()).toBe(items()[1].textContent);
		expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		for (let i = 0; i < items().length + 2; i++) press("ArrowDown");
		expect(selected()).toBe(items().at(-1)?.textContent);
		press("Tab");
		expect(selected()).toBe(items().at(-1)?.textContent);
	});

	it("selects the first result again when the text changes", async () => {
		show();
		press("ArrowDown");
		press("ArrowDown");
		type(label("new_terminal"));
		expect(selected()).toContain(label("new_terminal"));
		press("Enter");
		expect(props.onOpenChange).toHaveBeenCalledWith(false);
		expect(props.onNavigate).not.toHaveBeenCalled();
		await nextFrame();
		expect(props.onNavigate).toHaveBeenCalledWith("terminals");
	});

	it("runs nothing on Enter when nothing matches", () => {
		show();
		type("zzzzqqq");
		press("Enter");
		expect(props.onOpenChange).not.toHaveBeenCalled();
	});

	it("runs a command clicked, the one under the mouse being selected", async () => {
		show();
		const search = screen.getByText(label("search_tasks")).closest("button") as HTMLElement;
		fireEvent.mouseEnter(search);
		expect(selected()).toContain(label("search_tasks"));
		fireEvent.click(search);
		await nextFrame();
		expect(props.onNavigate).toHaveBeenCalledWith("kanban");
	});

	it.each([
		["open_sandbox_settings", "sandbox"],
		["open_anomaly_settings", "anomaly-detection"],
		["open_router_settings", "llm-router"],
		["open_scheduler_settings", "scheduler"],
	])("opens the settings on %s", async (id, section) => {
		show();
		fireEvent.click(screen.getByText(label(id)));
		await nextFrame();
		expect(props.onOpenSettingsSection).toHaveBeenCalledWith(section);
	});

	it("offers the settings sections only when the app can open one", () => {
		show({ onOpenSettingsSection: undefined });
		expect(screen.queryByText(label("open_sandbox_settings"))).toBeNull();
		expect(screen.getByText(label("go_settings"))).toBeInTheDocument();
	});

	it("finds a command letter by letter when no word matches", () => {
		show();
		type("crtsk");
		expect(screen.getByText(label("create_task"))).toBeInTheDocument();
		expect(screen.getByText(tr("categories.tasks"))).toBeInTheDocument();
	});

	it("closes on Escape, from the field or around it, and on a click outside", () => {
		const { container } = show();
		press("Escape");
		expect(props.onOpenChange).toHaveBeenCalledTimes(1);
		const backdrop = container.firstElementChild as HTMLElement;
		fireEvent.keyDown(backdrop, { key: "a" });
		expect(props.onOpenChange).toHaveBeenCalledTimes(1);
		fireEvent.keyDown(backdrop, { key: "Escape" });
		expect(props.onOpenChange).toHaveBeenCalledTimes(2);
		// A click inside the palette keeps it open.
		fireEvent.click(input());
		expect(props.onOpenChange).toHaveBeenCalledTimes(2);
		fireEvent.click(backdrop);
		expect(props.onOpenChange).toHaveBeenLastCalledWith(false);
		expect(props.onOpenChange).toHaveBeenCalledTimes(3);
	});

	it("starts empty and focused each time it opens", async () => {
		const view = show();
		type("terminal");
		view.rerender(<CommandPalette open={false} {...props} />);
		view.rerender(<CommandPalette open {...props} />);
		expect(input()).toHaveValue("");
		await nextFrame();
		expect(input()).toHaveFocus();
	});
});
