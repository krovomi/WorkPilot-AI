/** Settings, PR captures: each choice is saved into `captures` without losing the others. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../shared/types";
import { CapturesSettings } from "../CapturesSettings";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

beforeAll(() => {
	// Radix Select reads pointer capture, which jsdom does not have.
	Object.assign(HTMLElement.prototype, {
		hasPointerCapture: () => false,
		releasePointerCapture: () => undefined,
	});
});

const config = (captures?: ProjectEnvConfig["captures"]) =>
	({ captures }) as unknown as ProjectEnvConfig;

const pick = (label: string, option: string) => {
	const trigger = screen.getByLabelText(label);
	trigger.focus();
	fireEvent.keyDown(trigger, { key: "ArrowDown" });
	fireEvent.click(screen.getByRole("option", { name: option }));
};

describe("CapturesSettings", () => {
	it("shows the defaults when the project has no captures settings", () => {
		render(<CapturesSettings envConfig={null} updateEnvConfig={vi.fn()} />);
		expect(screen.getByLabelText("settings:captures.modeLabel")).toHaveTextContent(
			"settings:captures.mode.auto",
		);
		expect(screen.getByLabelText("settings:captures.publishLabel")).toHaveTextContent(
			"settings:captures.publish.auto",
		);
		expect(screen.getByRole("switch", { name: "settings:captures.compare" })).toBeChecked();
		expect(screen.getByRole("switch", { name: "settings:captures.mask" })).toBeChecked();
		expect(
			screen.getByRole("switch", { name: "settings:captures.publishUnchecked" }),
		).not.toBeChecked();
		expect(screen.getByLabelText("settings:captures.retention")).toHaveValue(30);
		expect(screen.getByLabelText("settings:captures.branch")).toHaveValue("");
		expect(screen.getByLabelText("settings:captures.selectors")).toHaveValue("");
	});

	it("saves the mode and the publish choice next to what was already saved", () => {
		const update = vi.fn();
		render(
			<CapturesSettings envConfig={config({ branch: "shots" })} updateEnvConfig={update} />,
		);
		pick("settings:captures.modeLabel", "settings:captures.mode.never");
		expect(update).toHaveBeenLastCalledWith({ captures: { branch: "shots", mode: "never" } });
		pick("settings:captures.publishLabel", "settings:captures.publish.review");
		expect(update).toHaveBeenLastCalledWith({
			captures: { branch: "shots", publish: "review" },
		});
	});

	it("saves each switch", () => {
		const update = vi.fn();
		render(
			<CapturesSettings
				envConfig={config({ compare: false, mask: false, publishUnchecked: true })}
				updateEnvConfig={update}
			/>,
		);
		fireEvent.click(screen.getByRole("switch", { name: "settings:captures.compare" }));
		expect(update).toHaveBeenLastCalledWith({
			captures: { compare: true, mask: false, publishUnchecked: true },
		});
		fireEvent.click(screen.getByRole("switch", { name: "settings:captures.mask" }));
		expect(update).toHaveBeenLastCalledWith({
			captures: { compare: false, mask: true, publishUnchecked: true },
		});
		fireEvent.click(screen.getByRole("switch", { name: "settings:captures.publishUnchecked" }));
		expect(update).toHaveBeenLastCalledWith({
			captures: { compare: false, mask: false, publishUnchecked: false },
		});
	});

	it("saves the masked selectors and the branch on blur, only when they changed", () => {
		const update = vi.fn();
		render(
			<CapturesSettings
				envConfig={config({ maskSelectors: ".email", branch: "shots" })}
				updateEnvConfig={update}
			/>,
		);
		const selectors = screen.getByLabelText("settings:captures.selectors");
		fireEvent.blur(selectors);
		expect(update).not.toHaveBeenCalled();
		fireEvent.change(selectors, { target: { value: ".email, .phone" } });
		fireEvent.blur(selectors);
		expect(update).toHaveBeenLastCalledWith({
			captures: { maskSelectors: ".email, .phone", branch: "shots" },
		});

		const branch = screen.getByLabelText("settings:captures.branch");
		fireEvent.blur(branch);
		expect(update).toHaveBeenCalledTimes(1);
		fireEvent.change(branch, { target: { value: "captures" } });
		fireEvent.blur(branch);
		expect(update).toHaveBeenLastCalledWith({
			captures: { maskSelectors: ".email", branch: "captures" },
		});
	});

	it("saves a retention between 0 and 3650 days and puts back the saved one otherwise", () => {
		const update = vi.fn();
		render(<CapturesSettings envConfig={config({ retentionDays: 7 })} updateEnvConfig={update} />);
		const days = screen.getByLabelText("settings:captures.retention");
		expect(days).toHaveValue(7);
		fireEvent.blur(days);
		expect(update).not.toHaveBeenCalled();

		fireEvent.change(days, { target: { value: "90" } });
		fireEvent.blur(days);
		expect(update).toHaveBeenLastCalledWith({ captures: { retentionDays: 90 } });

		fireEvent.change(days, { target: { value: "5000" } });
		fireEvent.blur(days);
		expect(days).toHaveValue(7);
		fireEvent.change(days, { target: { value: "" } });
		fireEvent.blur(days);
		expect(days).toHaveValue(7);
		expect(update).toHaveBeenCalledTimes(1);
	});

	it("puts back 30 days when nothing is saved and the entry is not a number", () => {
		render(<CapturesSettings envConfig={config({})} updateEnvConfig={vi.fn()} />);
		const days = screen.getByLabelText("settings:captures.retention");
		fireEvent.change(days, { target: { value: "-1" } });
		fireEvent.blur(days);
		expect(days).toHaveValue(30);
	});

	it("follows a new saved value from the project", () => {
		const { rerender } = render(
			<CapturesSettings envConfig={config({ retentionDays: 7 })} updateEnvConfig={vi.fn()} />,
		);
		rerender(
			<CapturesSettings
				envConfig={config({ retentionDays: 14, branch: "b", maskSelectors: ".x" })}
				updateEnvConfig={vi.fn()}
			/>,
		);
		expect(screen.getByLabelText("settings:captures.retention")).toHaveValue(14);
		expect(screen.getByLabelText("settings:captures.branch")).toHaveValue("b");
		expect(screen.getByLabelText("settings:captures.selectors")).toHaveValue(".x");
	});
});
