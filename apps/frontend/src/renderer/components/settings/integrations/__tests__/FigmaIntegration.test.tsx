import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FigmaIntegration } from "../FigmaIntegration";

const getFigmaTokenStatus = vi.fn();
const setFigmaToken = vi.fn();

const status = (configured: boolean, fromEnvironment = false) => ({
	success: true,
	data: { configured, fromEnvironment },
});

async function show() {
	await act(async () => {
		render(<FigmaIntegration projectId="p1" />);
	});
}
const field = () => screen.getByLabelText("Personal access token") as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "Save" });

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window.electronAPI, { getFigmaTokenStatus, setFigmaToken });
	getFigmaTokenStatus.mockResolvedValue(status(false));
	setFigmaToken.mockResolvedValue({ success: true });
});

describe("FigmaIntegration", () => {
	it("says no token is set, and only saves a typed one", async () => {
		await show();
		expect(getFigmaTokenStatus).toHaveBeenCalledWith("p1");
		expect(screen.getByText("No token configured.")).toBeInTheDocument();
		expect(field()).toHaveAttribute("type", "password");
		expect(saveButton()).toBeDisabled();
		fireEvent.change(field(), { target: { value: "   " } });
		expect(saveButton()).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
	});

	it("saves the token, clears the field and reads the status again", async () => {
		await show();
		getFigmaTokenStatus.mockResolvedValue(status(true));
		fireEvent.change(field(), { target: { value: "figd_test" } });
		let answer!: (value: unknown) => void;
		setFigmaToken.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		fireEvent.click(saveButton());
		expect(setFigmaToken).toHaveBeenCalledWith("p1", "figd_test");
		// While saving the button only spins.
		expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
		await act(async () => answer({ success: true }));
		expect(field().value).toBe("");
		expect(screen.getByText("A token is configured for this project.")).toBeInTheDocument();
	});

	it("removes a token saved for the project", async () => {
		getFigmaTokenStatus.mockResolvedValue(status(true));
		await show();
		getFigmaTokenStatus.mockResolvedValue(status(false));
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove" })));
		expect(setFigmaToken).toHaveBeenCalledWith("p1", "");
		expect(screen.getByText("No token configured.")).toBeInTheDocument();
	});

	it("cannot remove a token that comes from the environment", async () => {
		getFigmaTokenStatus.mockResolvedValue(status(true, true));
		await show();
		expect(screen.getByText(/FIGMA_ACCESS_TOKEN environment variable/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
	});

	it.each([
		["a malformed token", () => Promise.resolve({ success: false, error: "invalid-token" }), "This does not look like a Figma token."],
		["a refusal", () => Promise.resolve({ success: false, error: "disk" }), "The token could not be saved."],
		["a rejected call", () => Promise.reject(new Error("ipc")), "The token could not be saved."],
	])("keeps the token typed after %s", async (_name, outcome, message) => {
		await show();
		fireEvent.change(field(), { target: { value: "nope" } });
		setFigmaToken.mockImplementationOnce(outcome);
		await act(async () => fireEvent.click(saveButton()));
		expect(screen.getByText(message)).toBeInTheDocument();
		expect(field().value).toBe("nope");
		expect(saveButton()).not.toBeDisabled();
		expect(getFigmaTokenStatus).toHaveBeenCalledTimes(1);
	});

	it.each([
		["an unreadable status", () => Promise.resolve({ success: false })],
		["a status without data", () => Promise.resolve({ success: true })],
	])("shows no token for %s", async (_name, outcome) => {
		getFigmaTokenStatus.mockImplementation(outcome);
		await show();
		expect(screen.getByText("No token configured.")).toBeInTheDocument();
	});

	it("says the save failed without the IPC", async () => {
		Object.assign(window.electronAPI, { getFigmaTokenStatus: undefined, setFigmaToken: undefined });
		await show();
		fireEvent.change(field(), { target: { value: "figd_test" } });
		await act(async () => fireEvent.click(saveButton()));
		expect(screen.getByText("The token could not be saved.")).toBeInTheDocument();
	});
});
