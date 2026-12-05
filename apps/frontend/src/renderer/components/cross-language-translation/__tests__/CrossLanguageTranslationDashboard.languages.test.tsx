/**
 * The translation view's language pickers: WLangage is read, never written,
 * so it is not offered as a target and a WLangage source cannot be swapped.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useCrossLangTranslationStore } from "../../../stores/cross-language-translation-store";
import { useProjectStore } from "../../../stores/project-store";
import { CrossLanguageTranslationDashboard } from "../CrossLanguageTranslationDashboard";

beforeAll(() => {
	// Radix Select reads pointer capture and scrolls its items, which jsdom does not do.
	Object.assign(HTMLElement.prototype, {
		hasPointerCapture: () => false,
		releasePointerCapture: () => undefined,
		scrollIntoView: () => undefined,
	});
});

beforeEach(() => {
	(globalThis as { electronAPI?: unknown }).electronAPI = {
		invoke: vi.fn(async () => ({ success: false })),
	};
	useProjectStore.setState({ projects: [], selectedProjectId: null, activeProjectId: null } as never);
	useCrossLangTranslationStore.setState({
		sourceLang: "python",
		targetLang: "typescript",
		status: "idle",
		inputCode: "",
		outputCode: "",
	});
});

function openPicker(id: string) {
	const trigger = document.getElementById(id) as HTMLElement;
	trigger.focus();
	fireEvent.keyDown(trigger, { key: "ArrowDown" });
}

describe("CrossLanguageTranslationDashboard languages", () => {
	it("offers every language but WLangage as the target, and saves the one picked", () => {
		render(<CrossLanguageTranslationDashboard />);
		openPicker("translation-target");
		expect(screen.queryByRole("option", { name: "WLangage (WinDev)" })).toBeNull();
		fireEvent.click(screen.getByRole("option", { name: "Go" }));
		expect(useCrossLangTranslationStore.getState().targetLang).toBe("go");
	});

	it("offers WLangage as the source, then cannot swap it into the target", () => {
		render(<CrossLanguageTranslationDashboard />);
		const swap = screen.getByRole("button", { name: "Swap languages" });
		expect(swap).toBeEnabled();
		openPicker("translation-source");
		fireEvent.click(screen.getByRole("option", { name: "WLangage (WinDev)" }));
		expect(useCrossLangTranslationStore.getState().sourceLang).toBe("wlangage");
		expect(swap).toBeDisabled();
	});
});
