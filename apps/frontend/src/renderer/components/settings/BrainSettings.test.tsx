/**
 * The brain in Settings: plug a folder (an Obsidian vault) and/or a git
 * remote, and see what is plugged in.
 */

import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";

const mockFetchSettings = vi.fn();
const mockSaveSettings = vi.fn();
const mockSync = vi.fn();

vi.mock("../../lib/agent-tools-api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/agent-tools-api")>()),
	fetchBrainSettings: (...args: unknown[]) => mockFetchSettings(...args),
	saveBrainSettings: (...args: unknown[]) => mockSaveSettings(...args),
	syncBrain: (...args: unknown[]) => mockSync(...args),
}));

import { useBrainStore } from "../../stores/brain-store";
import { BrainSettings } from "./BrainSettings";

const base = {
	path: "/home/me/.workpilot/brain",
	defaultPath: "/home/me/.workpilot/brain",
	source: "default",
	envVariable: "WORKPILOT_BRAIN_DIR",
	configPath: "/home/me/.workpilot/brain.json",
	enabled: true,
	active: false,
	exists: false,
	folderExists: false,
	git: false,
	gitAvailable: true,
	remote: null,
	obsidianVault: false,
	notes: 0,
	proposals: 0,
};

beforeEach(async () => {
	await i18n.changeLanguage("en");
	mockFetchSettings.mockReset();
	mockSaveSettings.mockReset();
	mockSync.mockReset();
	useBrainStore.setState({
		settings: null,
		unavailable: false,
		error: null,
		errorDetail: null,
		saving: false,
		lastSync: null,
	});
	Object.assign(window.electronAPI, {
		selectDirectory: vi.fn().mockResolvedValue("/home/me/Documents/Vault"),
	});
});
afterEach(cleanup);

it("plugs an Obsidian vault and a GitHub repository", async () => {
	mockFetchSettings.mockResolvedValue({ ok: true, data: { settings: base } });
	mockSaveSettings.mockResolvedValue({
		ok: true,
		data: {
			settings: {
				...base,
				path: "/home/me/Documents/Vault",
				source: "config",
				active: true,
				exists: true,
				git: true,
				obsidianVault: true,
				remote: "https://github.com/me/brain.git",
				notes: 12,
			},
		},
	});
	render(<BrainSettings />);

	fireEvent.click(await screen.findByRole("button", { name: /Browse/ }));
	await waitFor(() =>
		expect(screen.getByLabelText("Brain folder (Obsidian vault)")).toHaveValue(
			"/home/me/Documents/Vault",
		),
	);
	fireEvent.change(screen.getByLabelText("Remote git repository (GitHub…)"), {
		target: { value: "me/brain" },
	});
	fireEvent.click(screen.getByRole("button", { name: /Save and connect/ }));

	await waitFor(() =>
		expect(mockSaveSettings).toHaveBeenCalledWith(
			{ path: "/home/me/Documents/Vault", remote: "me/brain", connect: true },
		),
	);
	expect(await screen.findByText("Obsidian vault detected")).toBeInTheDocument();
	expect(screen.getByText("Plugged in: 12 notes")).toBeInTheDocument();
	expect(screen.getByText("Remote: https://github.com/me/brain.git")).toBeInTheDocument();
});

it("shows the backend's refusal", async () => {
	mockFetchSettings.mockResolvedValue({ ok: true, data: { settings: base } });
	mockSaveSettings.mockResolvedValue({
		ok: false,
		error: "outside-home",
	});
	render(<BrainSettings />);
	fireEvent.change(await screen.findByLabelText("Brain folder (Obsidian vault)"), {
		target: { value: "/etc" },
	});
	fireEvent.click(screen.getByRole("button", { name: /Save and connect/ }));
	expect(await screen.findByRole("alert")).toHaveTextContent(/inside your home folder/);
});

it("says a Windows path is accepted when the backend runs under WSL", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: {
			settings: {
				...base,
				wsl: true,
				homeRoots: ["/home/me", "/mnt/c/Users/Me"],
			},
		},
	});
	render(<BrainSettings />);
	expect(await screen.findByTestId("brain-wsl-hint")).toHaveTextContent(
		/folder on a Windows drive is accepted/,
	);
});

it("opens the folder picker on the Windows drive under WSL", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: {
			settings: { ...base, wsl: true, browseRoot: "/mnt/c/Users/Me" },
		},
	});
	render(<BrainSettings />);
	fireEvent.click(await screen.findByRole("button", { name: /Browse/ }));
	await waitFor(() =>
		expect(window.electronAPI.selectDirectory).toHaveBeenCalledWith(
			expect.objectContaining({ defaultPath: "/mnt/c/Users/Me" }),
		),
	);
});

it("explains a refused Windows system folder", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: { settings: { ...base, wsl: true } },
	});
	mockSaveSettings.mockResolvedValue({ ok: false, error: "windows-system" });
	render(<BrainSettings />);
	fireEvent.change(await screen.findByLabelText("Brain folder (Obsidian vault)"), {
		target: { value: "C:\\Windows\\Vault" },
	});
	fireEvent.click(screen.getByRole("button", { name: /Save and connect/ }));
	expect(await screen.findByRole("alert")).toHaveTextContent(
		/This Windows folder is refused/,
	);
});

it("says nothing about WSL elsewhere", async () => {
	mockFetchSettings.mockResolvedValue({ ok: true, data: { settings: base } });
	render(<BrainSettings />);
	await screen.findByLabelText("Brain folder (Obsidian vault)");
	expect(screen.queryByTestId("brain-wsl-hint")).toBeNull();
});

it("does not pretend to choose the folder when the environment does", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: { settings: { ...base, source: "env", path: "/srv/brain", exists: true } },
	});
	render(<BrainSettings />);
	expect(await screen.findByLabelText("Brain folder (Obsidian vault)")).toBeDisabled();
	expect(screen.getByText(/WORKPILOT_BRAIN_DIR environment variable/)).toBeInTheDocument();
});

it("says what git answered when a sync fails", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: {
			settings: {
				...base,
				exists: true,
				git: true,
				active: true,
				remote: "https://github.com/me/vault.git",
			},
		},
	});
	mockSync.mockResolvedValue({
		ok: false,
		error: "rejected",
		detail: "! [rejected] main -> main (fetch first)",
	});
	render(<BrainSettings />);
	fireEvent.click(await screen.findByRole("button", { name: /Sync now/ }));
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent(/GitHub refused the push/);
	expect(alert).toHaveTextContent("git said: ! [rejected] main -> main (fetch first)");
});

it("says the brain is a desktop feature when the backend refuses", async () => {
	mockFetchSettings.mockResolvedValue({ ok: false, error: "The brain is a desktop feature" });
	render(<BrainSettings />);
	expect(await screen.findByText("The shared brain is a desktop app feature.")).toBeInTheDocument();
});

it("unplugs the brain and goes back to the default folder", async () => {
	mockFetchSettings.mockResolvedValue({
		ok: true,
		data: { settings: { ...base, path: "/home/me/Vault", source: "config" } },
	});
	mockSaveSettings.mockResolvedValue({
		ok: true,
		data: { settings: { ...base, path: "/home/me/Vault", enabled: false } },
	});
	render(<BrainSettings />);
	const folder = await screen.findByLabelText("Brain folder (Obsidian vault)");
	expect(folder).toHaveValue("/home/me/Vault");
	fireEvent.click(screen.getByRole("button", { name: "Default location" }));
	expect(folder).toHaveValue(base.defaultPath);
	expect(screen.getByRole("button", { name: "Default location" })).toBeDisabled();
	fireEvent.click(screen.getByRole("switch", { name: "Plug the brain into WorkPilot" }));
	await waitFor(() =>
		expect(mockSaveSettings).toHaveBeenCalledWith(
			expect.objectContaining({ enabled: false, connect: false }),
		),
	);
});
