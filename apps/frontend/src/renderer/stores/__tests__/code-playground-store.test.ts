/**
 * Code playground: a dialog opened on an idea, a generation that keeps the
 * dialog open, and runner events followed to the ready playground. Without a
 * bridge (browser preview) nothing throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	openCodePlaygroundDialog,
	setupCodePlaygroundListeners,
	startPlayground,
	useCodePlaygroundStore,
} from "../code-playground-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = [
	"onCodePlaygroundStreamChunk",
	"onCodePlaygroundStatus",
	"onCodePlaygroundError",
	"onCodePlaygroundComplete",
];
let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useCodePlaygroundStore.getState();

beforeEach(() => {
	api = { startCodePlayground: vi.fn() };
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	vi.stubGlobal("electronAPI", api);
	store().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("the dialog", () => {
	it("opens on an idea with the chosen kinds, defaulting to HTML in an iframe", () => {
		store().openDialog("A todo list", "react", "webcontainer" as never);
		expect(store()).toMatchObject({
			isOpen: true,
			initialIdea: "A todo list",
			playgroundType: "react",
			sandboxType: "webcontainer",
		});
		store().openDialog("Clock");
		expect(store()).toMatchObject({ playgroundType: "html", sandboxType: "iframe" });
		store().setPlaygroundType("vue" as never);
		store().setSandboxType("docker" as never);
		expect(store()).toMatchObject({ playgroundType: "vue", sandboxType: "docker" });
	});

	it("opens empty from the menu and closes on a clean slate", () => {
		useCodePlaygroundStore.setState({ initialIdea: "old", phase: "error", error: "x" });
		openCodePlaygroundDialog();
		expect(store()).toMatchObject({ isOpen: true, initialIdea: "", phase: "idle", error: null });
		useCodePlaygroundStore.setState({ phase: "ready", result: {} as never });
		store().closeDialog();
		expect(store()).toMatchObject({ isOpen: false, phase: "idle", result: null });
	});
});

describe("generation", () => {
	it("asks main to generate and keeps the dialog open", () => {
		store().openDialog("Clock");
		startPlayground("p1", "Clock", "html", "iframe");
		expect(api.startCodePlayground).toHaveBeenCalledWith("p1", "Clock", "html", "iframe");
		expect(store()).toMatchObject({
			isOpen: true,
			phase: "generating",
			status: "Starting playground generation...",
		});
	});

	it("follows the runner to the ready playground and unsubscribes", () => {
		const off = setupCodePlaygroundListeners();
		store().setPhase("generating");
		handlers.onCodePlaygroundStatus("Writing files");
		handlers.onCodePlaygroundStreamChunk("<div>");
		handlers.onCodePlaygroundStreamChunk("</div>");
		expect(store()).toMatchObject({ status: "Writing files", streamingOutput: "<div></div>" });
		handlers.onCodePlaygroundComplete({ files: [] });
		expect(store()).toMatchObject({ phase: "ready", result: { files: [] } });
		handlers.onCodePlaygroundError("model refused");
		expect(store()).toMatchObject({ phase: "error", error: "model refused" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});

	it("does nothing without a bridge", () => {
		vi.stubGlobal("electronAPI", {});
		startPlayground("p1", "Clock", "html", "iframe");
		expect(store().phase).toBe("generating");
		const off = setupCodePlaygroundListeners();
		off();
		vi.stubGlobal("electronAPI", undefined);
		startPlayground("p1", "Clock", "html", "iframe");
		setupCodePlaygroundListeners()();
		expect(api.startCodePlayground).not.toHaveBeenCalled();
	});
});
