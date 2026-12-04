/**
 * The ui-ux-pro-max section: on by default, each switch saves its own key,
 * and writing the design system into the project only counts while it is on.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../shared/types";
import { UiUxSettings } from "../UiUxSettings";

const onUpdate = vi.fn();
const show = (uiux: ProjectEnvConfig["uiux"]) => render(<UiUxSettings uiux={uiux} onUpdate={onUpdate} />);
const switches = () => [
	screen.getByRole("switch", { name: "Use on UI tasks" }),
	screen.getByRole("switch", { name: "Write the design system into the project" }),
];

beforeEach(() => onUpdate.mockReset());

describe("UiUxSettings", () => {
	it("has both switches on by default and saves each one", () => {
		show(undefined);
		const [use, write] = switches();
		expect(use).toBeChecked();
		expect(write).toBeChecked();
		fireEvent.click(write);
		expect(onUpdate).toHaveBeenLastCalledWith("persistMaster", false);
		fireEvent.click(use);
		expect(onUpdate).toHaveBeenLastCalledWith("enabled", false);
	});

	it("locks the project write off while the design system is off", () => {
		show({ enabled: false, persistMaster: true });
		const [use, write] = switches();
		expect(use).not.toBeChecked();
		expect(write).not.toBeChecked();
		expect(write).toBeDisabled();
	});

	it("shows the project write off when only it was turned off", () => {
		show({ enabled: true, persistMaster: false });
		const [use, write] = switches();
		expect(use).toBeChecked();
		expect(write).not.toBeChecked();
	});
});
