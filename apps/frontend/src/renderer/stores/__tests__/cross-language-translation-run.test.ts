/**
 * A translation run: streamed chunks while it runs, the translated code and
 * its tests at the end, a cancel that goes back to idle, and the history read
 * again after every run. Failures keep the page usable and say why.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCrossLangTranslationStore } from "../cross-language-translation-store";

const invoke = vi.fn();
const removeListener = vi.fn();
let onChunk: ((chunk: string) => void) | undefined;
const store = () => useCrossLangTranslationStore.getState();

beforeEach(() => {
	invoke.mockReset();
	removeListener.mockReset();
	onChunk = undefined;
	vi.stubGlobal("electronAPI", {
		invoke,
		onIpcEvent: vi.fn((_channel: string, cb: (chunk: string) => void) => {
			onChunk = cb;
			return removeListener;
		}),
	});
	useCrossLangTranslationStore.setState({
		sourceLang: "python",
		targetLang: "typescript",
		inputCode: "print(1)",
		outputCode: "",
		testCode: "",
		streamBuffer: "",
		status: "idle",
		history: [],
		error: null,
		preserveComments: true,
		generateTests: false,
	});
});

afterEach(() => vi.unstubAllGlobals());

/** Answers the translate call with `answer`, the history call with `history`. */
function answer(result: unknown, history: unknown = { success: true, data: [] }) {
	invoke.mockImplementation(async (channel: string) => {
		if (channel === "crossLangTranslation:translate") {
			onChunk?.("const x");
			onChunk?.(" = 1;");
			expect(store().streamBuffer).toBe("const x = 1;");
			if (result instanceof Error) throw result;
			return result;
		}
		if (channel === "crossLangTranslation:getHistory") return history;
		return undefined;
	});
}

describe("translating", () => {
	it("keeps the translated code and its tests, then reads the history", async () => {
		store().setGenerateTests(true);
		store().setPreserveComments(false);
		answer(
			{ success: true, data: { translated_code: "const x = 1;", test_code: "test()" } },
			{ success: true, data: [{ id: "h1", status: "complete" }] },
		);
		await store().translate("/repo");
		expect(invoke).toHaveBeenCalledWith("crossLangTranslation:translate", {
			projectDir: "/repo",
			sourceLang: "python",
			targetLang: "typescript",
			code: "print(1)",
			preserveComments: false,
			generateTests: true,
		});
		expect(store()).toMatchObject({
			status: "complete",
			outputCode: "const x = 1;",
			testCode: "test()",
			resultLang: "typescript",
			streamBuffer: "",
		});
		expect(removeListener).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(store().history).toHaveLength(1));
	});

	it("shows empty code when the runner answers without any", async () => {
		answer({ success: true, data: {} });
		await store().translate("/repo");
		expect(store()).toMatchObject({ status: "complete", outputCode: "", testCode: "" });
	});

	it("goes back to idle when the run was cancelled", async () => {
		answer({ success: false, cancelled: true });
		await store().translate("/repo");
		expect(store()).toMatchObject({ status: "idle", streamBuffer: "" });
	});

	it("says why it failed, or that it failed", async () => {
		answer({ success: false, error: "model refused" });
		await store().translate("/repo");
		expect(store()).toMatchObject({ status: "failed", error: "model refused" });

		answer({ success: false });
		await store().translate("/repo");
		expect(store().error).toBe("Translation failed");

		answer(new Error("bridge down"));
		await store().translate("/repo");
		expect(store()).toMatchObject({ status: "failed", error: "Error: bridge down" });
		expect(removeListener).toHaveBeenCalledTimes(3);
	});

	it("still translates where no stream listener exists", async () => {
		vi.stubGlobal("electronAPI", { invoke });
		invoke.mockResolvedValue({ success: true, data: { translated_code: "ok" } });
		await store().translate("/repo");
		expect(store().outputCode).toBe("ok");
	});

	it("turns the result into the new source on swap", () => {
		useCrossLangTranslationStore.setState({ outputCode: "const x = 1;", testCode: "t" });
		store().swapLanguages();
		expect(store()).toMatchObject({
			sourceLang: "typescript",
			targetLang: "python",
			inputCode: "const x = 1;",
			outputCode: "",
			testCode: "",
		});
		store().setInputCode("x = 2");
		store().swapLanguages();
		expect(store()).toMatchObject({ sourceLang: "python", inputCode: "x = 2" });
	});
});

describe("cancel and history", () => {
	it("goes back to idle on cancel, and stays put when the call fails", async () => {
		useCrossLangTranslationStore.setState({ status: "translating" });
		invoke.mockResolvedValueOnce(undefined);
		await store().cancelTranslation("/repo");
		expect(invoke).toHaveBeenCalledWith("crossLangTranslation:cancel", "/repo");
		expect(store().status).toBe("idle");

		useCrossLangTranslationStore.setState({ status: "translating" });
		invoke.mockRejectedValueOnce(new Error("gone"));
		await store().cancelTranslation("/repo");
		expect(store().status).toBe("translating");
	});

	it("keeps the history when it cannot be read", async () => {
		useCrossLangTranslationStore.setState({ history: [{ id: "h1" }] as never });
		invoke.mockResolvedValueOnce({ success: false });
		await store().loadHistory("/repo");
		invoke.mockResolvedValueOnce({ success: true, data: "nope" });
		await store().loadHistory("/repo");
		invoke.mockResolvedValueOnce(undefined);
		await store().loadHistory("/repo");
		invoke.mockRejectedValueOnce(new Error("gone"));
		await store().loadHistory("/repo");
		expect(store().history).toEqual([{ id: "h1" }]);
	});

	it("clears the history, and keeps it when the call fails", async () => {
		useCrossLangTranslationStore.setState({ history: [{ id: "h1" }] as never });
		invoke.mockRejectedValueOnce(new Error("gone"));
		await store().clearHistory("/repo");
		expect(store().history).toHaveLength(1);
		invoke.mockResolvedValueOnce(undefined);
		await store().clearHistory("/repo");
		expect(invoke).toHaveBeenLastCalledWith("crossLangTranslation:clearHistory", "/repo");
		expect(store().history).toEqual([]);
	});

	it("takes any target that is not source-only", () => {
		store().setTargetLang("go");
		expect(store().targetLang).toBe("go");
	});

	it("clears the error", () => {
		useCrossLangTranslationStore.setState({ error: "x" });
		store().clearError();
		expect(store().error).toBeNull();
	});
});

describe("languages", () => {
	it("takes the runner's list, and keeps its own when the list is missing", async () => {
		const own = store().languages;
		invoke.mockResolvedValueOnce({ success: true, data: [] });
		await store().loadLanguages();
		invoke.mockResolvedValueOnce({ success: false });
		await store().loadLanguages();
		invoke.mockResolvedValueOnce(null);
		await store().loadLanguages();
		invoke.mockRejectedValueOnce(new Error("gone"));
		await store().loadLanguages();
		expect(store().languages).toBe(own);

		const list = [{ id: "ruby", label: "Ruby", extension: ".rb" }];
		invoke.mockResolvedValueOnce({ success: true, data: list });
		await store().loadLanguages();
		expect(store().languages).toEqual(list);
		useCrossLangTranslationStore.setState({ languages: own });
	});
});
