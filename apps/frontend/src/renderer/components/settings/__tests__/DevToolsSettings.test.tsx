import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../../../../shared/types";
import { DevToolsSettings } from "../DevToolsSettings";
import { pick, selects } from "./select-stub";

vi.mock("../../ui/select", () => import("./select-stub"));

const worktreeDetectTools = vi.fn();
const selectDirectory = vi.fn();

const detected = {
	ides: [{ id: "zed", name: "Zed (found)", path: "/usr/bin/zed", installed: true }],
	terminals: [
		{ id: "system", name: "System", path: "", installed: true },
		{ id: "kitty", name: "Kitty (found)", path: "/usr/bin/kitty", installed: true },
	],
};

function show(settings: Partial<AppSettings> = {}) {
	const change = vi.fn();
	const view = render(
		<DevToolsSettings settings={settings as AppSettings} onSettingsChange={change} />,
	);
	return { ...view, change };
}

/** The option labels of a stubbed Select, in order. */
const labels = (select: Element) =>
	Array.from(select.querySelectorAll("button[data-option]")).map((b) => b.textContent);

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window.electronAPI, { worktreeDetectTools, selectDirectory });
	worktreeDetectTools.mockResolvedValue({ success: true, data: detected });
});

describe("DevToolsSettings — detection", () => {
	it("lists the detected tools first, then the others, then Custom, and sums them up", async () => {
		const view = show();
		await waitFor(() => expect(screen.getByText("Detected on your system:")).toBeInTheDocument());
		const [ide, terminal] = selects(view.container);
		expect(ide.dataset.value).toBe("vscode");
		expect(terminal.dataset.value).toBe("system");

		const ides = labels(ide);
		expect(ides[0]).toBe("Zed (found)");
		expect(ides.at(-1)).toBe("Custom...");
		expect(ides).not.toContain("Zed");
		expect(ides).toContain("Visual Studio Code");

		const terminals = labels(terminal);
		expect(terminals.slice(0, 2)).toEqual(["System Terminal", "Kitty (found)"]);
		expect(terminals.at(-1)).toBe("Custom...");
		expect(terminals).not.toContain("Kitty");
		expect(terminals.filter((l) => l === "System Terminal")).toHaveLength(1);

		// A check mark beside each detected option only.
		expect(ide.querySelector('[data-option="zed"] svg')).not.toBeNull();
		expect(ide.querySelector('[data-option="vscode"] svg')).toBeNull();
		expect(terminal.querySelector('[data-option="system"] svg')).not.toBeNull();

		const summary = screen.getByText("Detected on your system:").parentElement as HTMLElement;
		expect(summary).toHaveTextContent("Zed (found)");
		expect(summary).toHaveTextContent("Kitty (found)");
		expect(summary).not.toHaveTextContent("System");
	});

	it("says when nothing beyond the system terminal was found", async () => {
		worktreeDetectTools.mockResolvedValue({
			success: true,
			data: { ides: [], terminals: [{ id: "system", name: "System", path: "", installed: true }] },
		});
		show();
		expect(
			await screen.findByText(
				"No additional tools detected (VS Code and system terminal will be used)",
			),
		).toBeInTheDocument();
	});

	it("keeps one entry in the summary per kind when an IDE is found but no terminal", async () => {
		worktreeDetectTools.mockResolvedValue({
			success: true,
			data: { ides: detected.ides, terminals: [] },
		});
		show();
		await screen.findByText("Detected on your system:");
		expect(screen.queryByText(/No additional tools detected/)).not.toBeInTheDocument();
	});

	it.each([
		[{ success: false, error: "no PATH" }, "no PATH"],
		[{ success: false }, "Failed to detect tools"],
		[{ success: true }, "Failed to detect tools"],
	])("shows why detection failed (%j)", async (result, message) => {
		worktreeDetectTools.mockResolvedValue(result);
		show();
		expect(await screen.findByText(message)).toBeInTheDocument();
		expect(screen.queryByText("Detected on your system:")).not.toBeInTheDocument();
	});

	it.each([
		[() => Promise.reject(new Error("ipc down")), "ipc down"],
		[() => Promise.reject("odd"), "Failed to detect tools"],
	])("shows why detection threw (%#)", async (outcome, message) => {
		worktreeDetectTools.mockImplementation(outcome);
		show();
		expect(await screen.findByText(message)).toBeInTheDocument();
	});

	it("does nothing without the detection API, and detects again on demand", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		Object.assign(window.electronAPI, { worktreeDetectTools: undefined });
		show();
		const again = screen.getByRole("button", { name: /Detect Again/ });
		await waitFor(() => expect(again).not.toBeDisabled());
		expect(warn).toHaveBeenCalledWith("[DevToolsSettings] Detection API not available");
		warn.mockRestore();

		let answer!: (value: unknown) => void;
		worktreeDetectTools.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		Object.assign(window.electronAPI, { worktreeDetectTools });
		fireEvent.click(again);
		expect(again).toBeDisabled();
		await act(async () => answer({ success: true, data: detected }));
		expect(again).not.toBeDisabled();
		expect(screen.getByText("Detected on your system:")).toBeInTheDocument();
	});
});

describe("DevToolsSettings — choices", () => {
	it("picks an IDE and a terminal, dropping a custom path when leaving Custom", async () => {
		const settings = { preferredIDE: "custom", customIDEPath: "/opt/ide" } as Partial<AppSettings>;
		const { container, change } = show(settings);
		await screen.findByText("Detected on your system:");
		const [ide, terminal] = selects(container);

		act(() => pick(ide, "zed"));
		expect(change).toHaveBeenLastCalledWith({ ...settings, preferredIDE: "zed", customIDEPath: undefined });
		act(() => pick(ide, "custom"));
		expect(change).toHaveBeenLastCalledWith({ ...settings, preferredIDE: "custom", customIDEPath: "/opt/ide" });

		act(() => pick(terminal, "kitty"));
		expect(change).toHaveBeenLastCalledWith({
			...settings,
			preferredTerminal: "kitty",
			customTerminalPath: undefined,
		});
	});

	it("keeps the custom terminal path when Custom is picked again", async () => {
		const settings = { preferredTerminal: "custom", customTerminalPath: "/opt/term" } as Partial<AppSettings>;
		const { container, change } = show(settings);
		await screen.findByText("Detected on your system:");
		act(() => pick(selects(container)[1], "custom"));
		expect(change).toHaveBeenLastCalledWith({
			...settings,
			preferredTerminal: "custom",
			customTerminalPath: "/opt/term",
		});
	});

	it("hides the custom paths unless Custom is chosen", async () => {
		show({ preferredIDE: "zed", preferredTerminal: "kitty" });
		await screen.findByText("Detected on your system:");
		expect(document.getElementById("custom-ide-path")).toBeNull();
		expect(document.getElementById("custom-terminal-path")).toBeNull();
	});

	it("types or browses for the custom IDE and terminal paths", async () => {
		const settings = { preferredIDE: "custom", preferredTerminal: "custom" } as Partial<AppSettings>;
		const { change } = show(settings);
		await screen.findByText("Detected on your system:");
		const idePath = document.getElementById("custom-ide-path") as HTMLInputElement;
		const terminalPath = document.getElementById("custom-terminal-path") as HTMLInputElement;
		expect(idePath.value).toBe("");
		expect(terminalPath.value).toBe("");

		fireEvent.change(idePath, { target: { value: "/a/ide" } });
		expect(change).toHaveBeenLastCalledWith({ ...settings, customIDEPath: "/a/ide" });
		fireEvent.change(terminalPath, { target: { value: "/a/term" } });
		expect(change).toHaveBeenLastCalledWith({ ...settings, customTerminalPath: "/a/term" });

		const [browseIde, browseTerminal] = screen.getAllByRole("button", { name: /browse/i });
		selectDirectory.mockResolvedValueOnce("/picked/ide");
		await act(async () => fireEvent.click(browseIde));
		expect(change).toHaveBeenLastCalledWith({ ...settings, customIDEPath: "/picked/ide" });
		selectDirectory.mockResolvedValueOnce("/picked/term");
		await act(async () => fireEvent.click(browseTerminal));
		expect(change).toHaveBeenLastCalledWith({ ...settings, customTerminalPath: "/picked/term" });

		change.mockClear();
		selectDirectory.mockResolvedValue(null);
		await act(async () => fireEvent.click(browseIde));
		await act(async () => fireEvent.click(browseTerminal));
		expect(change).not.toHaveBeenCalled();
	});

	it("shows saved custom paths", async () => {
		show({
			preferredIDE: "custom",
			customIDEPath: "/x/ide",
			preferredTerminal: "custom",
			customTerminalPath: "/x/term",
		});
		await screen.findByText("Detected on your system:");
		expect((document.getElementById("custom-ide-path") as HTMLInputElement).value).toBe("/x/ide");
		expect((document.getElementById("custom-terminal-path") as HTMLInputElement).value).toBe("/x/term");
	});

	it("names terminals automatically by default and toggles YOLO mode with its warning", async () => {
		const { change, rerender } = show();
		await screen.findByText("Detected on your system:");
		const autoName = document.getElementById("auto-name-claude-terminals") as HTMLElement;
		const yolo = document.getElementById("yolo-mode") as HTMLElement;
		expect(autoName).toHaveAttribute("aria-checked", "true");
		expect(yolo).toHaveAttribute("aria-checked", "false");
		expect(screen.queryByText(/bypasses Claude's permission system/)).not.toBeInTheDocument();

		fireEvent.click(autoName);
		expect(change).toHaveBeenLastCalledWith({ autoNameClaudeTerminals: false });
		fireEvent.click(yolo);
		expect(change).toHaveBeenLastCalledWith({ dangerouslySkipPermissions: true });

		rerender(
			<DevToolsSettings
				settings={{ autoNameClaudeTerminals: false, dangerouslySkipPermissions: true } as AppSettings}
				onSettingsChange={change}
			/>,
		);
		expect(document.getElementById("auto-name-claude-terminals")).toHaveAttribute("aria-checked", "false");
		expect(screen.getByText(/bypasses Claude's permission system/)).toBeInTheDocument();
	});
});
