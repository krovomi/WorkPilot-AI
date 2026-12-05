import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../../../shared/i18n";
import { AppSettingsDialog } from "./AppSettings";

/** Settings opens the forge accounts, Code mode and approval tiers pages. */

function noop() {
	// The dialog stays open whatever happens.
}

describe("AppSettings, pages added since 1.5.0", () => {
	afterEach(async () => {
		cleanup();
		// Radix FocusScope dispatches its unmount event from a timer: let it run
		// before the file's jsdom goes away.
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	});

	it("opens the forge accounts page", async () => {
		(globalThis as unknown as { electronAPI?: Record<string, unknown> }).electronAPI = {
			...(globalThis as unknown as { electronAPI?: Record<string, unknown> }).electronAPI,
			listForgeAccounts: async () => ({ success: true, data: [] }),
		};
		render(<AppSettingsDialog open onOpenChange={noop} initialSection="forge-accounts" />);
		expect(await screen.findByRole("button", { name: "Add an account" })).toBeInTheDocument();
	});

	it("opens the Code mode page", async () => {
		render(<AppSettingsDialog open onOpenChange={noop} initialSection="code-mode" />);
		expect(await screen.findByTestId("code-mode-auto")).toBeInTheDocument();
	});

	it("opens the approval tiers page", async () => {
		render(<AppSettingsDialog open onOpenChange={noop} initialSection="approvals" />);
		expect(await screen.findByTestId("approval-mode-observe")).toBeInTheDocument();
	});
});
