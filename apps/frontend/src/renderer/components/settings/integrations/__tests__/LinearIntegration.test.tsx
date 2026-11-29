import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LinearSyncStatus, ProjectEnvConfig } from "../../../../../shared/types";
import { LinearIntegration } from "../LinearIntegration";

function show(
	envConfig: Partial<ProjectEnvConfig> | null,
	props: Partial<{
		showLinearKey: boolean;
		linearConnectionStatus: LinearSyncStatus | null;
		isCheckingLinear: boolean;
	}> = {},
) {
	const updateEnvConfig = vi.fn();
	const setShowLinearKey = vi.fn();
	const onOpenLinearImport = vi.fn();
	const view = render(
		<LinearIntegration
			envConfig={envConfig as ProjectEnvConfig | null}
			updateEnvConfig={updateEnvConfig}
			showLinearKey={props.showLinearKey ?? false}
			setShowLinearKey={setShowLinearKey}
			linearConnectionStatus={props.linearConnectionStatus ?? null}
			isCheckingLinear={props.isCheckingLinear ?? false}
			onOpenLinearImport={onOpenLinearImport}
		/>,
	);
	return { ...view, updateEnvConfig, setShowLinearKey, onOpenLinearImport };
}

describe("LinearIntegration", () => {
	it("shows nothing before the project's configuration is read", () => {
		expect(show(null).container).toBeEmptyDOMElement();
	});

	it("turns the sync on, and keeps its settings hidden while it is off", () => {
		const { updateEnvConfig } = show({ linearEnabled: false });
		expect(screen.queryByText("API Key")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("switch"));
		expect(updateEnvConfig).toHaveBeenCalledWith({ linearEnabled: true });
	});

	it("edits the key, shows it on demand, and edits the team and project", () => {
		const { updateEnvConfig, setShowLinearKey, rerender } = show({ linearEnabled: true });
		const key = screen.getByPlaceholderText("lin_api_xxxxxxxx");
		expect(key).toHaveAttribute("type", "password");
		expect(key).toHaveValue("");
		expect(screen.getByRole("link", { name: "Linear Settings" })).toHaveAttribute(
			"href",
			"https://linear.app/settings/api",
		);
		// No key yet: no connection status, no import.
		expect(screen.queryByText("Connection Status")).not.toBeInTheDocument();

		fireEvent.change(key, { target: { value: "lin_api_test" } });
		expect(updateEnvConfig).toHaveBeenCalledWith({ linearApiKey: "lin_api_test" });
		fireEvent.click(screen.getByRole("button", { name: "Show the value" }));
		expect(setShowLinearKey).toHaveBeenCalledWith(true);

		fireEvent.change(screen.getByPlaceholderText("Auto-detected"), { target: { value: "TEAM" } });
		expect(updateEnvConfig).toHaveBeenCalledWith({ linearTeamId: "TEAM" });
		fireEvent.change(screen.getByPlaceholderText("Auto-created"), { target: { value: "PRJ" } });
		expect(updateEnvConfig).toHaveBeenCalledWith({ linearProjectId: "PRJ" });

		rerender(
			<LinearIntegration
				envConfig={{ linearEnabled: true, linearTeamId: "T1", linearProjectId: "P1" } as ProjectEnvConfig}
				updateEnvConfig={updateEnvConfig}
				showLinearKey
				setShowLinearKey={setShowLinearKey}
				linearConnectionStatus={null}
				isCheckingLinear={false}
				onOpenLinearImport={vi.fn()}
			/>,
		);
		expect(screen.getByPlaceholderText("lin_api_xxxxxxxx")).toHaveAttribute("type", "text");
		fireEvent.click(screen.getByRole("button", { name: "Hide the value" }));
		expect(setShowLinearKey).toHaveBeenLastCalledWith(false);
		expect(screen.getByPlaceholderText("Auto-detected")).toHaveValue("T1");
		expect(screen.getByPlaceholderText("Auto-created")).toHaveValue("P1");
	});

	it("turns real-time sync on, with its warning once on", () => {
		const { updateEnvConfig, rerender } = show({ linearEnabled: true });
		expect(screen.queryByText(/new Linear issues will be automatically imported/)).not.toBeInTheDocument();
		const [, realtime] = screen.getAllByRole("switch");
		expect(realtime).toHaveAttribute("aria-checked", "false");
		fireEvent.click(realtime);
		expect(updateEnvConfig).toHaveBeenCalledWith({ linearRealtimeSync: true });

		rerender(
			<LinearIntegration
				envConfig={{ linearEnabled: true, linearRealtimeSync: true } as ProjectEnvConfig}
				updateEnvConfig={updateEnvConfig}
				showLinearKey={false}
				setShowLinearKey={vi.fn()}
				linearConnectionStatus={null}
				isCheckingLinear={false}
				onOpenLinearImport={vi.fn()}
			/>,
		);
		expect(screen.getByText(/imported into WorkPilot AI/)).toBeInTheDocument();
		expect(screen.getAllByRole("switch")[1]).toHaveAttribute("aria-checked", "true");
	});

	it.each<[string, Partial<{ linearConnectionStatus: LinearSyncStatus; isCheckingLinear: boolean }>, string]>([
		["while checking", { isCheckingLinear: true }, "Checking..."],
		["connected to a team", { linearConnectionStatus: { connected: true, teamName: "Core" } as LinearSyncStatus }, "Connected to Core"],
		["connected", { linearConnectionStatus: { connected: true } as LinearSyncStatus }, "Connected"],
		["refused", { linearConnectionStatus: { connected: false, error: "Bad key" } as LinearSyncStatus }, "Bad key"],
		["not connected", {}, "Not connected"],
	])("says the connection state %s", (_name, props, text) => {
		show({ linearEnabled: true, linearApiKey: "lin_api_test" }, props);
		expect(screen.getByText("Connection Status")).toBeInTheDocument();
		expect(screen.getByText(text)).toBeInTheDocument();
	});

	it("offers to import the tasks once connected, with their count", () => {
		const { onOpenLinearImport } = show(
			{ linearEnabled: true, linearApiKey: "lin_api_test" },
			{ linearConnectionStatus: { connected: true, issueCount: 12 } as LinearSyncStatus },
		);
		expect(screen.getByText("12+ tasks available to import")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /Import Tasks from Linear/ }));
		expect(onOpenLinearImport).toHaveBeenCalled();
	});

	it("leaves out the count and the import when Linear does not say", () => {
		show({ linearEnabled: true, linearApiKey: "lin_api_test" }, {
			linearConnectionStatus: { connected: false, issueCount: 3 } as LinearSyncStatus,
		});
		expect(screen.queryByText(/tasks available/)).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Import Tasks/ })).not.toBeInTheDocument();
	});
});
