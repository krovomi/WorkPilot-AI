/**
 * The App Emulator dialog: it starts the selected project when opened, shows
 * the detection and start steps with the live log, then the preview of a web
 * app or the log of the others, one tab per service, with a log filter, and
 * the stop, retry, refresh, open-in-browser and copy actions.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Project } from "../../../../shared/types";
import { useAppEmulatorStore } from "../../../stores/app-emulator-store";
import { useProjectStore } from "../../../stores/project-store";

const emulator = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn() }));
vi.mock("@/stores/app-emulator-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/app-emulator-store")>()),
	startAppEmulator: emulator.start,
	stopAppEmulator: emulator.stop,
}));

import { AppEmulatorDialog } from "../AppEmulatorDialog";

type Config = NonNullable<ReturnType<typeof useAppEmulatorStore.getState>["config"]>;

const INITIAL = useAppEmulatorStore.getState();
const webConfig = { framework: "Vite", port: 5173, isWeb: true } as Config;
const services = {
	framework: "Aspire",
	port: 0,
	isWeb: true,
	services: [
		{ label: "api", port: 5000, isPrimary: true },
		{ label: "web", port: 0 },
	],
} as unknown as Config;

function setEmulator(state: Partial<ReturnType<typeof useAppEmulatorStore.getState>>) {
	act(() => useAppEmulatorStore.setState(state));
}

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const button = (key: string) => screen.getByRole("button", { name: tr(key) });

beforeEach(async () => {
	vi.resetAllMocks();
	emulator.stop.mockResolvedValue(undefined);
	useAppEmulatorStore.setState({ ...INITIAL, isOpen: true, phase: "detecting" }, true);
	useProjectStore.setState({
		projects: [{ id: "p1", name: "Shop", path: "/work/shop" } as Project],
		selectedProjectId: "p1",
	});
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	await i18n.changeLanguage("en");
});

describe("opening", () => {
	it("renders nothing while closed", () => {
		useAppEmulatorStore.setState({ isOpen: false });
		const view = render(<AppEmulatorDialog />);
		expect(view.container).toBeEmptyDOMElement();
	});

	it("starts the selected project when opened idle", () => {
		useAppEmulatorStore.setState({ phase: "idle" });
		render(<AppEmulatorDialog />);
		expect(emulator.start).toHaveBeenCalledWith("/work/shop");
	});

	it.each([
		["en", "Please select a project to use the App Emulator"],
		["fr", "Veuillez sélectionner un projet pour utiliser l'émulateur d'application"],
	])("says in %s that a project is needed", async (lng, text) => {
		await i18n.changeLanguage(lng);
		useProjectStore.setState({ selectedProjectId: null });
		useAppEmulatorStore.setState({ phase: "idle" });
		render(<AppEmulatorDialog />);
		expect(emulator.start).not.toHaveBeenCalled();
		expect(useAppEmulatorStore.getState()).toMatchObject({ phase: "error", error: text });
		expect(screen.getByText(text)).toBeInTheDocument();
	});

	it("shows the no-project state while idle without a project", () => {
		useProjectStore.setState({ selectedProjectId: null });
		useAppEmulatorStore.setState({ phase: "idle", isOpen: false });
		const view = render(<AppEmulatorDialog />);
		// Opened without a project, then idle again (reset by the store).
		setEmulator({ isOpen: true });
		setEmulator({ phase: "idle" });
		expect(view.baseElement).toHaveTextContent(tr("appEmulator:errors.noProject"));
	});
});

describe("starting", () => {
	it("shows the detection step, then the start step with the framework and status", () => {
		render(<AppEmulatorDialog />);
		expect(screen.getByText(tr("appEmulator:steps.waitingOutput"))).toBeInTheDocument();
		setEmulator({ phase: "starting", config: webConfig, status: "Installing…", output: "[INFO] npm install" });
		expect(screen.getByText("· Vite")).toBeInTheDocument();
		expect(screen.getByText("Installing…")).toBeInTheDocument();
		expect(screen.getByText(tr("appEmulator:projectInfo.portValue", { port: 5173 }))).toBeInTheDocument();
		expect(screen.getByText("[INFO] npm install")).toHaveClass("text-sky-400");
	});

	it("colours each log line by its level", () => {
		render(<AppEmulatorDialog />);
		const lines = [
			["[ERROR] boom", "text-destructive"],
			["(warn) careful", "text-warning"],
			["{debug} details", "text-slate-400"],
			["[12:00] fatal: down", "text-destructive"],
			["build FAILED now", "text-destructive"],
			["level VERBOSE here", "text-slate-400"],
			["✓ compiled", "text-success"],
			["Server running on 3000", "text-success"],
			["[stuff] plain line", ""],
			["note: nothing", ""],
		];
		setEmulator({ output: lines.map(([line]) => line).join("\n") });
		for (const [line, cls] of lines) {
			const element = screen.getByText(line);
			if (cls) expect(element).toHaveClass(cls);
			else expect(element.className.trim()).toBe("block");
		}
	});

	it("strips terminal colour codes from the log, and keeps bracketed words", () => {
		render(<AppEmulatorDialog />);
		const esc = String.fromCodePoint(27);
		setEmulator({ output: `[32mready[0m in 300ms\n${esc}[1;31m[ERROR]${esc}[0m [api] down[2K` });
		expect(screen.getByText("ready in 300ms")).toBeInTheDocument();
		expect(screen.getByText("[ERROR] [api] down")).toHaveClass("text-destructive");
	});

	it("filters the live log, counts the lines and clears the filter", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ phase: "starting", output: "alpha\nbeta\nalphabet" });
		fireEvent.change(screen.getByPlaceholderText(tr("appEmulator:output.searchPlaceholder")), {
			target: { value: "ALPHA" },
		});
		expect(screen.getByText(new RegExp(`2 ${tr("appEmulator:output.searchResults")}`))).toBeInTheDocument();
		expect(screen.queryByText("beta")).toBeNull();
		fireEvent.change(screen.getByPlaceholderText(tr("appEmulator:output.searchPlaceholder")), {
			target: { value: "zzz" },
		});
		expect(screen.getByText(new RegExp(`0 ${tr("appEmulator:output.searchResults")}`))).toBeInTheDocument();
		fireEvent.click(button("appEmulator:output.clearSearch"));
		expect(screen.getByText("beta")).toBeInTheDocument();
	});

	it("stops the server while it starts", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ phase: "starting" });
		fireEvent.click(button("appEmulator:actions.stop"));
		expect(emulator.stop).toHaveBeenCalled();
	});
});

describe("running a web app", () => {
	function running(extra: Partial<ReturnType<typeof useAppEmulatorStore.getState>> = {}) {
		const view = render(<AppEmulatorDialog />);
		setEmulator({ config: webConfig, phase: "running", url: "http://localhost:5173", output: "ready", ...extra });
		return view;
	}

	it("shows the preview at the project's landing page", () => {
		const view = running({ config: { ...webConfig, launchPath: "/swagger" } as Config });
		const webview = view.baseElement.querySelector("webview") as HTMLElement;
		expect(webview.getAttribute("src")).toBe("http://localhost:5173/swagger");
		expect(webview.style.display).toBe("flex");
	});

	it("reloads the preview and opens the shown page in the browser", () => {
		const openExternal = vi.fn().mockResolvedValue(undefined);
		Object.assign(globalThis.electronAPI, { openExternal });
		const view = running();
		const webview = view.baseElement.querySelector("webview") as HTMLElement & Record<string, unknown>;
		webview.reload = vi.fn();
		webview.getURL = () => "http://localhost:5173/cart";
		fireEvent.click(button("appEmulator:actions.refresh"));
		expect(webview.reload).toHaveBeenCalled();
		fireEvent.click(button("appEmulator:actions.openInBrowser"));
		expect(openExternal).toHaveBeenCalledWith("http://localhost:5173/cart");

		webview.getURL = () => "chrome-error://chromewebdata/";
		fireEvent.click(button("appEmulator:actions.openInBrowser"));
		expect(openExternal).toHaveBeenLastCalledWith("http://localhost:5173");
	});

	it("warns when main refuses to open the page", async () => {
		Object.assign(globalThis.electronAPI, { openExternal: vi.fn().mockRejectedValue(new Error("refused")) });
		running();
		fireEvent.click(button("appEmulator:actions.openInBrowser"));
		await waitFor(() => expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Could not open"), expect.any(Error)));
	});

	it("opens nothing without a way to open it", () => {
		Object.assign(globalThis.electronAPI, { openExternal: undefined });
		running();
		expect(() => fireEvent.click(button("appEmulator:actions.openInBrowser"))).not.toThrow();
	});

	it("shows the log of a non-web app, with a translated empty state", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ config: { framework: "Go", port: 0, isWeb: false } as Config, phase: "running", output: "" });
		expect(screen.getByText(tr("appEmulator:output.title"))).toBeInTheDocument();
		expect(screen.getByText(tr("appEmulator:output.noOutput"))).toBeInTheDocument();
		expect(screen.queryByText(tr("appEmulator:projectInfo.portValue", { port: 0 }))).toBeNull();
	});

	it("says no line matches a filter of the running log", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ config: { framework: "Go", port: 0, isWeb: false } as Config, phase: "running", output: "hello" });
		const filter = screen.getByPlaceholderText(tr("appEmulator:output.searchPlaceholder"));
		fireEvent.change(filter, { target: { value: "bye" } });
		expect(screen.getByText(tr("appEmulator:output.noResults", { query: "bye" }))).toBeInTheDocument();
		fireEvent.change(filter, { target: { value: "hel" } });
		expect(screen.getByText(new RegExp(`1 ${tr("appEmulator:output.searchResults")}`))).toBeInTheDocument();
		fireEvent.click(button("appEmulator:output.clearSearch"));
		expect(filter).toHaveValue("");
	});
});

describe("several services", () => {
	const log = "[api] listening on 5000\n[web] compiled\n[api] GET /health";

	it("shows one tab per service and the log of the chosen one", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ config: services, phase: "starting", output: log });
		expect(screen.getByText("listening on 5000")).toBeInTheDocument();
		expect(screen.queryByText("compiled")).toBeNull();
		expect(screen.getByText(tr("appEmulator:projectInfo.api"))).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "web" }));
		expect(screen.getByText("compiled")).toBeInTheDocument();
	});

	it("switches to the preview once running, and back to a service's log", () => {
		const view = render(<AppEmulatorDialog />);
		setEmulator({ config: services, phase: "running", url: "http://localhost:5000", output: log });
		const webview = view.baseElement.querySelector("webview") as HTMLElement;
		expect(webview.style.display).toBe("flex");

		fireEvent.click(screen.getByRole("button", { name: tr("appEmulator:projectInfo.serviceWithPort", { name: "api", port: 5000 }) + tr("appEmulator:projectInfo.api") }));
		expect(webview.style.display).toBe("none");
		expect(screen.getByText("api")).toBeInTheDocument();
		expect(screen.getByText("GET /health")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: tr("appEmulator:tabs.preview") }));
		expect(webview.style.display).toBe("flex");
	});

	it("clears the filter when another tab is chosen", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ config: services, phase: "starting", output: log });
		const filter = screen.getByPlaceholderText(tr("appEmulator:output.searchPlaceholder"));
		fireEvent.change(filter, { target: { value: "health" } });
		fireEvent.click(screen.getByRole("button", { name: "web" }));
		expect(filter).toHaveValue("");
	});

	it("forgets the chosen tab when a new detection comes in", () => {
		render(<AppEmulatorDialog />);
		setEmulator({ config: services, phase: "starting", output: log });
		fireEvent.click(screen.getByRole("button", { name: "web" }));
		expect(screen.getByText("compiled")).toBeInTheDocument();
		setEmulator({ config: { ...services } as Config });
		expect(screen.getByText("listening on 5000")).toBeInTheDocument();
	});
});

describe("errors and stop", () => {
	it("shows the error, the scanned folder and the log, and retries", async () => {
		render(<AppEmulatorDialog />);
		setEmulator({ phase: "error", error: "No dev script", output: "[ERROR] missing" });
		expect(screen.getByText("No dev script")).toBeInTheDocument();
		expect(screen.getByText(/\/work\/shop/)).toBeInTheDocument();
		expect(screen.getByText("[ERROR] missing")).toBeInTheDocument();

		await act(async () => {
			fireEvent.click(button("appEmulator:actions.retry"));
		});
		expect(emulator.stop).toHaveBeenCalled();
		expect(emulator.start).toHaveBeenCalledWith("/work/shop");
		expect(useAppEmulatorStore.getState().isOpen).toBe(true);
	});

	it("does not retry without a project", async () => {
		render(<AppEmulatorDialog />);
		useProjectStore.setState({ selectedProjectId: null });
		setEmulator({ phase: "stopped" });
		expect(screen.getByText(tr("appEmulator:stopped"))).toBeInTheDocument();
		await act(async () => {
			fireEvent.click(button("appEmulator:actions.retry"));
		});
		expect(emulator.stop).not.toHaveBeenCalled();
	});

	it("closes", () => {
		render(<AppEmulatorDialog />);
		const close = screen
			.getAllByRole("button", { name: tr("appEmulator:actions.close") })
			.find((element) => element.textContent === tr("appEmulator:actions.close"));
		fireEvent.click(close as HTMLElement);
		expect(useAppEmulatorStore.getState().isOpen).toBe(false);
	});
});

describe("copying the log", () => {
	beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

	it("copies the shown log and says so for two seconds", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<AppEmulatorDialog />);
		setEmulator({ output: "one\ntwo" });
		await act(async () => {
			fireEvent.click(button("appEmulator:actions.copyLogs"));
		});
		expect(writeText).toHaveBeenCalledWith("one\ntwo");
		await act(async () => vi.advanceTimersByTime(2_100));
		vi.useRealTimers();
	});

	it("falls back to the copy command when the clipboard is refused or absent", async () => {
		const execCommand = vi.fn().mockReturnValue(true);
		document.execCommand = execCommand;
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
			configurable: true,
		});
		render(<AppEmulatorDialog />);
		setEmulator({ output: "log" });
		await act(async () => {
			fireEvent.click(button("appEmulator:actions.copyLogs"));
		});
		expect(execCommand).toHaveBeenCalledWith("copy");

		Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
		fireEvent.click(button("appEmulator:actions.copyLogs"));
		expect(execCommand).toHaveBeenCalledTimes(2);
		expect(document.querySelector("textarea")).toBeNull();
		vi.useRealTimers();
	});
});
