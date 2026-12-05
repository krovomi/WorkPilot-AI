/**
 * The rtk section of the settings: always shown, it says how to install rtk
 * when it is missing, and the second switch only counts while the first is on.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RtkStatus } from "../../../lib/agent-tools-api";
import { useRtkStore } from "../../../stores/rtk-store";
import { TokenSavingsSettings } from "../TokenSavingsSettings";

const load = vi.fn(async () => undefined);
const onUpdate = vi.fn();

const status = (installed: boolean, hook?: boolean): RtkStatus =>
	({
		readiness: {
			installed,
			checks: hook === undefined ? [] : [{ name: "terminal-hook", ok: hook }],
		},
	}) as unknown as RtkStatus;

const show = (
	tokenSavings?: { rtkEnabled?: boolean; rtkModelFacing?: boolean },
	projectPath?: string,
) =>
	render(
		<TokenSavingsSettings
			tokenSavings={tokenSavings}
			projectPath={projectPath}
			onUpdate={onUpdate}
		/>,
	);
const routeSwitch = () =>
	screen.getByRole("switch", { name: "Route agent commands through rtk" });
const captureSwitch = () =>
	screen.getByRole("switch", { name: "Also condense WorkPilot's own captures" });

let initial: ReturnType<typeof useRtkStore.getState>;
beforeEach(() => {
	initial = useRtkStore.getState();
	load.mockClear();
	onUpdate.mockReset();
	useRtkStore.setState({ load, status: null });
});
afterEach(() => useRtkStore.setState(initial, true));

describe("TokenSavingsSettings", () => {
	it("reads the status of the project it is shown for", () => {
		show(undefined, "/work/app");
		expect(load).toHaveBeenCalledWith("/work/app");
	});

	it("says how to install rtk while the status is unknown or rtk is missing", () => {
		const { unmount } = show();
		expect(screen.getByText("rtk is not installed on this machine.")).toBeInTheDocument();
		expect(screen.getByText("brew install rtk")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "rtk on GitHub" })).toHaveAttribute(
			"href",
			"https://github.com/rtk-ai/rtk",
		);
		unmount();
		useRtkStore.setState({ status: status(false) });
		show();
		expect(screen.getByText("brew install rtk")).toBeInTheDocument();
	});

	it("asks for the terminal hook when rtk is installed without it", () => {
		useRtkStore.setState({ status: status(true) });
		const { unmount } = show();
		expect(screen.queryByText("brew install rtk")).not.toBeInTheDocument();
		expect(screen.getByText("rtk init -g")).toBeInTheDocument();
		unmount();
		useRtkStore.setState({ status: status(true, false) });
		show();
		expect(screen.getByText("rtk init -g")).toBeInTheDocument();
	});

	it("says nothing more once rtk and its hook are in place", () => {
		useRtkStore.setState({ status: status(true, true) });
		show();
		expect(screen.queryByText("rtk init -g")).not.toBeInTheDocument();
		expect(screen.queryByText("brew install rtk")).not.toBeInTheDocument();
	});

	it("has both switches on by default and saves each one", () => {
		show();
		expect(routeSwitch()).toBeChecked();
		expect(captureSwitch()).toBeChecked();
		expect(captureSwitch()).toBeEnabled();
		fireEvent.click(captureSwitch());
		expect(onUpdate).toHaveBeenLastCalledWith("rtkModelFacing", false);
		fireEvent.click(routeSwitch());
		expect(onUpdate).toHaveBeenLastCalledWith("rtkEnabled", false);
	});

	it("keeps the captures switch off and locked while routing is off", () => {
		show({ rtkEnabled: false, rtkModelFacing: true });
		expect(routeSwitch()).not.toBeChecked();
		expect(captureSwitch()).not.toBeChecked();
		expect(captureSwitch()).toBeDisabled();
	});

	it("shows the captures switch off when only it was turned off", () => {
		show({ rtkEnabled: true, rtkModelFacing: false });
		expect(routeSwitch()).toBeChecked();
		expect(captureSwitch()).not.toBeChecked();
	});
});
