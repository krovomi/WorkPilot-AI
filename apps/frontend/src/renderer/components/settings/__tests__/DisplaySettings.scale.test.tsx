/**
 * The interface scale: a preset applies at once, the slider and the +/- buttons
 * wait for Apply (the views reload on a new scale), and the log order.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_SETTINGS } from "../../../../shared/constants";
import type { AppSettings } from "../../../../shared/types";
import { useSettingsStore } from "../../../stores/settings-store";
import { pick, selects } from "./select-stub";
import { DisplaySettings } from "../DisplaySettings";

vi.mock("../../ui/select", () => import("./select-stub"));

const onSettingsChange = vi.fn();
const show = (settings: Partial<AppSettings> = {}) =>
	render(
		<DisplaySettings
			settings={{ ...DEFAULT_APP_SETTINGS, ...settings } as AppSettings}
			onSettingsChange={onSettingsChange}
		/>,
	);
const storeScale = () => useSettingsStore.getState().settings.uiScale;
const lastScale = () => onSettingsChange.mock.lastCall?.[0].uiScale;
const apply = () => screen.getByRole("button", { name: "Apply" });
const less = () => screen.getByRole("button", { name: "Decrease the scale by 5%" });
const more = () => screen.getByRole("button", { name: "Increase the scale by 5%" });

let initial: ReturnType<typeof useSettingsStore.getState>;
beforeEach(() => {
	initial = useSettingsStore.getState();
	onSettingsChange.mockReset();
});
afterEach(() => useSettingsStore.setState(initial, true));

describe("DisplaySettings — scale", () => {
	it("applies a preset at once", () => {
		show();
		expect(screen.getByRole("button", { name: /100%/ })).toHaveClass("border-primary");
		fireEvent.click(screen.getByRole("button", { name: /125%/ }));
		expect(lastScale()).toBe(125);
		expect(storeScale()).toBe(125);
		expect(apply()).toBeDisabled();
	});

	it("keeps the slider and the buttons pending until Apply", () => {
		show();
		expect(apply()).toBeDisabled();
		fireEvent.change(screen.getByRole("slider", { name: "Fine-tune Scale" }), { target: { value: "150" } });
		expect(lastScale()).toBe(150);
		expect(screen.getByText("150%", { selector: "span" })).toBeInTheDocument();
		fireEvent.click(more());
		expect(lastScale()).toBe(155);
		fireEvent.click(less());
		fireEvent.click(less());
		expect(lastScale()).toBe(145);
		expect(storeScale()).not.toBe(145);

		fireEvent.click(apply());
		expect(storeScale()).toBe(145);
		expect(apply()).toBeDisabled();
	});

	it("a pending scale back on the applied one has nothing to apply", () => {
		show();
		fireEvent.click(more());
		expect(apply()).toBeEnabled();
		fireEvent.click(less());
		expect(apply()).toBeDisabled();
	});

	it("stops at both ends, and resets to 100%", () => {
		const view = show({ uiScale: 200 });
		expect(more()).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Reset to default (100%)" }));
		expect(lastScale()).toBe(100);
		expect(storeScale()).toBe(100);
		view.rerender(
			<DisplaySettings settings={{ ...DEFAULT_APP_SETTINGS, uiScale: 75 } as AppSettings} onSettingsChange={onSettingsChange} />,
		);
		expect(less()).toBeDisabled();
	});

	it("reads a missing scale as 100%, with no reset to offer", () => {
		show({ uiScale: undefined });
		expect(screen.getByText("100%", { selector: "span" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Reset to default (100%)" })).not.toBeInTheDocument();
	});
});

describe("DisplaySettings — log order", () => {
	it("is chronological by default and switches to newest first", () => {
		const view = show({ logOrder: undefined });
		const order = selects(view.container)[0];
		expect(order).toHaveAttribute("data-value", "chronological");
		pick(order, "reverse-chronological");
		expect(onSettingsChange).toHaveBeenCalledWith(expect.objectContaining({ logOrder: "reverse-chronological" }));
	});
});
