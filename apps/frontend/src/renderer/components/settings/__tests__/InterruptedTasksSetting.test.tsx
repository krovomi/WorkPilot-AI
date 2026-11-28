/** Settings, interrupted builds at launch: the saved choice pressed, a click saves another. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@shared/types";
import { InterruptedTasksSetting } from "../InterruptedTasksSetting";

const base = { theme: "system" } as unknown as AppSettings;

describe("InterruptedTasksSetting", () => {
	it("presses the saved choice, « ask » when nothing is saved", () => {
		const { rerender } = render(<InterruptedTasksSetting settings={base} onSettingsChange={vi.fn()} />);
		expect(screen.getByTestId("interrupted-setting-ask")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("interrupted-setting-always")).toHaveAttribute("aria-pressed", "false");
		rerender(
			<InterruptedTasksSetting
				settings={{ ...base, interruptedTasksOnLaunch: "never" } as AppSettings}
				onSettingsChange={vi.fn()}
			/>,
		);
		expect(screen.getByTestId("interrupted-setting-never")).toHaveAttribute("aria-pressed", "true");
	});

	it("saves the choice with the other settings", () => {
		const change = vi.fn();
		render(<InterruptedTasksSetting settings={base} onSettingsChange={change} />);
		fireEvent.click(screen.getByTestId("interrupted-setting-always"));
		expect(change).toHaveBeenCalledWith({ theme: "system", interruptedTasksOnLaunch: "always" });
	});
});
