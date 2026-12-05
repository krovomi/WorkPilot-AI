/**
 * The API profile dialog end to end: the presets, each validation message,
 * the connection test (with the stored key kept in main), the model overrides
 * sent on save, and the auto-hidden test result.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { APIProfile } from "@shared/types/profile";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pick, selects } from "./select-stub";
import { ProfileEditDialog } from "../ProfileEditDialog";

vi.mock("../../ui/select", () => import("./select-stub"));
vi.mock("../ModelSearchableSelect", () => ({
	ModelSearchableSelect: (props: { value: string; onChange: (v: string) => void; placeholder: string }) => (
		<input aria-label={props.placeholder} value={props.value} onChange={(e) => props.onChange(e.target.value)} />
	),
}));
const toast = vi.fn();
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const state = {
	saveProfile: vi.fn(),
	updateProfile: vi.fn(),
	testConnection: vi.fn(),
	profilesLoading: false,
	profilesError: null as string | null,
	isTestingConnection: false,
	testConnectionResult: null as null | { success: boolean; message: string },
};
vi.mock("../../../stores/settings-store", () => ({
	useSettingsStore: (selector: (s: typeof state) => unknown) => selector(state),
}));

const KEY = "sk-test-000000000000";
const stored: APIProfile = {
	id: "p-1",
	name: "Work",
	baseUrl: "https://api.example.com/",
	apiKey: "sk-test-••••0000",
	createdAt: 1,
	updatedAt: 1,
};
const onOpenChange = vi.fn();
const onSaved = vi.fn();
const show = (profile?: APIProfile) =>
	render(<ProfileEditDialog open onOpenChange={onOpenChange} onSaved={onSaved} profile={profile} />);
const type = (label: RegExp | string, value: string) =>
	fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Profile" })));
// Default and Sonnet share a placeholder: 0 default, 1 haiku, 2 sonnet, 3 opus
const model = (index: number, value: string) =>
	fireEvent.change(screen.getAllByLabelText(/^e\.g\., claude-/)[index], { target: { value } });
const cancelKeyChange = () => fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
const testButton = () => screen.getByRole("button", { name: /Test Connection/ });

beforeEach(() => {
	for (const fn of [state.saveProfile, state.updateProfile, state.testConnection, toast, onOpenChange, onSaved])
		fn.mockReset();
	state.saveProfile.mockResolvedValue(true);
	state.updateProfile.mockResolvedValue(true);
	Object.assign(state, {
		profilesLoading: false,
		profilesError: null,
		isTestingConnection: false,
		testConnectionResult: null,
	});
});

describe("ProfileEditDialog — create", () => {
	it("says what is missing or malformed before saving", async () => {
		show();
		await save();
		expect(screen.getByText("Name is required")).toBeInTheDocument();
		expect(screen.getByText("Base URL is required")).toBeInTheDocument();
		expect(screen.getByText("API Key is required")).toBeInTheDocument();

		type(/^Name/, "Mine");
		type(/^Base URL/, "ftp://nope");
		type(/^API Key/, "short");
		await save();
		expect(screen.queryByText("Name is required")).not.toBeInTheDocument();
		expect(screen.getByText(/Invalid URL format/)).toBeInTheDocument();
		expect(screen.getByText(/Invalid API Key format/)).toBeInTheDocument();
		expect(state.saveProfile).not.toHaveBeenCalled();
	});

	it("fills the URL and the name from a preset, keeping a name already typed", () => {
		show();
		const preset = () => selects(document.body)[0];
		act(() => pick(preset(), "openai"));
		expect(screen.getByLabelText(/^Base URL/)).toHaveValue("https://api.openai.com/v1");
		expect(screen.getByLabelText(/^Name/)).not.toHaveValue("");
		type(/^Name/, "Mine");
		act(() => pick(preset(), "anthropic"));
		expect(screen.getByLabelText(/^Name/)).toHaveValue("Mine");
		expect(screen.getByLabelText(/^Base URL/)).toHaveValue("https://api.anthropic.com");
	});

	it("saves the profile with only the models filled in, then closes", async () => {
		show();
		type(/^Name/, " Mine ");
		type(/^Base URL/, " https://api.example.com ");
		type(/^API Key/, ` ${KEY} `);
		model(0, " model-a ");
		model(3, "   ");
		await save();
		expect(state.saveProfile).toHaveBeenCalledWith({
			name: "Mine",
			baseUrl: "https://api.example.com",
			apiKey: KEY,
			models: { default: "model-a" },
		});
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Profile created" }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(onSaved).toHaveBeenCalled();
	});

	it("stays open when the store refuses the save, and shows its error", async () => {
		state.saveProfile.mockResolvedValue(false);
		state.profilesError = "Disk full";
		show();
		type(/^Name/, "Mine");
		type(/^Base URL/, "https://api.example.com");
		type(/^API Key/, KEY);
		await save();
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(toast).not.toHaveBeenCalled();
		expect(screen.getByText("Disk full")).toBeInTheDocument();
	});

	it("tests the connection with the typed key, after checking the URL and the key", async () => {
		show();
		expect(testButton()).toBeDisabled();
		type(/^Name/, "Mine");
		type(/^Base URL/, "https://api.example.com");
		expect(testButton()).toBeDisabled();
		type(/^API Key/, KEY);
		await act(async () => fireEvent.click(testButton()));
		expect(state.testConnection).toHaveBeenCalledWith(
			"https://api.example.com",
			KEY,
			expect.any(AbortSignal),
			undefined,
		);
	});

	it("shows the test result, then hides it after five seconds", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		state.testConnectionResult = { success: false, message: "401 Unauthorized" };
		show();
		expect(screen.getByText("401 Unauthorized")).toBeInTheDocument();
		expect(screen.getByText("Connection Failed")).toBeInTheDocument();
		await act(async () => vi.advanceTimersByTimeAsync(5000));
		expect(screen.queryByText("401 Unauthorized")).not.toBeInTheDocument();
		vi.useRealTimers();
	});

	it("shows a running test and a running save", () => {
		state.isTestingConnection = true;
		state.profilesLoading = true;
		show();
		expect(screen.getByRole("button", { name: /Testing/ })).toBeDisabled();
		expect(screen.getByRole("button", { name: /Saving/ })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
	});
});

describe("ProfileEditDialog — edit", () => {
	it("keeps the stored key, tests with it in main, and refuses it for another URL", async () => {
		show(stored);
		await act(async () => fireEvent.click(testButton()));
		expect(state.testConnection).toHaveBeenCalledWith(
			"https://api.example.com/",
			stored.apiKey,
			expect.any(AbortSignal),
			"p-1",
		);
		// The same URL with another case or no trailing slash keeps the key
		type(/^Base URL/, "HTTPS://API.EXAMPLE.COM");
		await save();
		expect(state.updateProfile).toHaveBeenCalledWith(
			expect.objectContaining({ baseUrl: "HTTPS://API.EXAMPLE.COM", apiKey: stored.apiKey, models: undefined }),
		);
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Profile updated" }));

		state.testConnection.mockReset();
		type(/^Base URL/, "https://other.example.com");
		await act(async () => fireEvent.click(testButton()));
		expect(state.testConnection).not.toHaveBeenCalled();
		expect(screen.getByText(/Enter the API key again/)).toBeInTheDocument();
		state.updateProfile.mockReset();
		await save();
		expect(state.updateProfile).not.toHaveBeenCalled();
	});

	it("can only test with a URL, and clears the test result when closed", async () => {
		state.testConnectionResult = { success: true, message: "Reached" };
		const view = show(stored);
		expect(screen.getByText("Reached")).toBeInTheDocument();
		type(/^Base URL/, " ");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Change/ })));
		type(/^Name/, "Work");
		type(/^API Key/, KEY);
		cancelKeyChange();
		expect(screen.getByLabelText(/^API Key/)).toBeDisabled();
		expect(testButton()).toBeDisabled();
		view.rerender(<ProfileEditDialog open={false} onOpenChange={onOpenChange} profile={stored} />);
		view.rerender(<ProfileEditDialog open onOpenChange={onOpenChange} profile={stored} />);
		expect(screen.queryByText("Reached")).not.toBeInTheDocument();
	});

	it("saves a new key and the models, and can go back to the stored key", async () => {
		show({ ...stored, models: { haiku: "old-haiku" } });
		fireEvent.click(screen.getByRole("button", { name: /Change/ }));
		type(/^API Key/, "bad key!");
		await save();
		expect(screen.getByText(/Invalid API Key format/)).toBeInTheDocument();
		cancelKeyChange();
		expect(screen.queryByText(/Invalid API Key format/)).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: /Change/ }));
		type(/^API Key/, KEY);
		model(2, "son");
		await act(async () => fireEvent.click(testButton()));
		expect(state.testConnection).toHaveBeenLastCalledWith(
			"https://api.example.com/",
			KEY,
			expect.any(AbortSignal),
			undefined,
		);
		await save();
		expect(state.updateProfile).toHaveBeenCalledWith(
			expect.objectContaining({ apiKey: KEY, models: { haiku: "old-haiku", sonnet: "son" } }),
		);
	});
});
