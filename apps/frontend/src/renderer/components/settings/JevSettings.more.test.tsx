/**
 * JEV settings, the rest: what the credential status says, deleting the key,
 * a declared workflow added to the overrides, and a save that fails.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useJevStore } from "../../stores/jev-store";
import { useSettingsStore } from "../../stores/settings-store";
import { JevSettings } from "./JevSettings";

const bridge = {
	getJevStatus: vi.fn(),
	saveJevKey: vi.fn(),
	clearJevKey: vi.fn(),
	saveSettings: vi.fn(),
};
const status = (configured: boolean, secureStorageAvailable = true) => ({
	success: true,
	data: { configured, secureStorageAvailable },
});

let api: Record<string, unknown>;
let saved: Record<string, unknown>;
let initialSettings: ReturnType<typeof useSettingsStore.getState>;
let initialJev: ReturnType<typeof useJevStore.getState>;
beforeEach(() => {
	initialSettings = useSettingsStore.getState();
	initialJev = useJevStore.getState();
	useSettingsStore.setState((s) => ({ settings: { ...s.settings, jev: { enabled: false } } }));
	useJevStore.setState({ status: null });
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.getJevStatus.mockResolvedValue(status(true));
	bridge.saveJevKey.mockResolvedValue({ success: true });
	bridge.clearJevKey.mockResolvedValue({ success: true });
	bridge.saveSettings.mockResolvedValue({ success: true });
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	saved = Object.fromEntries(Object.keys(bridge).map((name) => [name, api[name]]));
	Object.assign(api, bridge);
});
afterEach(() => {
	Object.assign(api, saved);
	useSettingsStore.setState(initialSettings, true);
	useJevStore.setState(initialJev, true);
});

const show = async () => {
	render(<JevSettings />);
	await act(async () => undefined);
};
const savedJev = () => bridge.saveSettings.mock.lastCall?.[0].jev;

describe("JevSettings — more", () => {
	it("says when the credential status cannot be read", async () => {
		bridge.getJevStatus.mockResolvedValue({ success: false });
		await show();
		expect(screen.getByText("Credential status unavailable")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Save / replace key" })).toBeDisabled();
	});

	it("says a key is configured, and that the OS cannot store a new one", async () => {
		bridge.getJevStatus.mockResolvedValue(status(true, false));
		await show();
		expect(screen.getByText("API key configured (not verified)")).toBeInTheDocument();
		expect(screen.getByText("Secure OS storage is unavailable.")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("API key"), { target: { value: "k" } });
		expect(screen.getByRole("button", { name: "Save / replace key" })).toBeDisabled();
	});

	it("deletes the stored key and reads the status again", async () => {
		await show();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete key" })));
		expect(bridge.clearJevKey).toHaveBeenCalled();
		expect(bridge.getJevStatus).toHaveBeenCalledTimes(2);
		expect(screen.getByText("Saved")).toBeInTheDocument();
	});

	it("keeps the typed key when the OS refuses it", async () => {
		bridge.saveJevKey.mockResolvedValue({ success: false });
		await show();
		const key = screen.getByLabelText("API key");
		fireEvent.change(key, { target: { value: "k" } });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save / replace key" })));
		expect(screen.getByText("Could not save. Check secure storage and try again.")).toBeInTheDocument();
		expect(key).toHaveValue("k");
	});

	it("says a save failed when the bridge throws", async () => {
		bridge.clearJevKey.mockRejectedValue(new Error("IPC"));
		await show();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete key" })));
		expect(screen.getByText("Could not save. Check secure storage and try again.")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Delete key" })).toBeEnabled();
	});

	it("turns JEV on by default and adds a declared workflow to the overrides", async () => {
		await show();
		fireEvent.click(screen.getByRole("checkbox", { name: "Enable by default" }));
		const add = screen.getByRole("button", { name: "Add workflow" });
		const id = screen.getByLabelText("Custom declared workflow ID");
		fireEvent.change(id, { target: { value: "Not valid!" } });
		expect(add).toBeDisabled();
		fireEvent.change(id, { target: { value: "release-train" } });
		fireEvent.click(add);
		expect(id).toHaveValue("");
		expect(screen.getByLabelText("release-train")).toHaveValue("inherit");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save settings" })));
		expect(savedJev()).toMatchObject({ enabled: true, workflows: { "release-train": "inherit" } });
		expect(screen.getByText("Saved")).toBeInTheDocument();
	});
});
