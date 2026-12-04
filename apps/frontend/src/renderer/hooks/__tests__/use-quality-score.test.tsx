/**
 * The PR quality score: a run shows its score, a failure shows its message
 * (or a plain one) and is passed on to the caller, loading always ends, and
 * reset empties the panel.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useQualityScore } from "../use-quality-score";

const quality = { analyzeQuality: vi.fn(), analyzePRQuality: vi.fn() };
const SCORE = { score: 82, grade: "B" };

beforeEach(() => {
	quality.analyzeQuality.mockReset();
	quality.analyzePRQuality.mockReset();
	vi.stubGlobal("electronAPI", { quality });
});
afterEach(() => vi.unstubAllGlobals());

describe("useQualityScore", () => {
	it("scores files, then a PR, and reset empties the panel", async () => {
		quality.analyzeQuality.mockResolvedValue(SCORE);
		quality.analyzePRQuality.mockResolvedValue({ ...SCORE, score: 90 });
		const { result } = renderHook(() => useQualityScore());
		await act(() => result.current.analyzeFiles(["a.ts"], "p1"));
		expect(quality.analyzeQuality).toHaveBeenCalledWith(["a.ts"], "p1");
		expect(result.current).toMatchObject({ score: SCORE, isLoading: false, error: null });
		await act(() => result.current.analyzePR(12, ["b.ts"], "p1"));
		expect(quality.analyzePRQuality).toHaveBeenCalledWith(12, ["b.ts"], "p1");
		expect(result.current.score).toMatchObject({ score: 90 });
		act(() => result.current.reset());
		expect(result.current).toMatchObject({ score: null, isLoading: false, error: null });
	});

	it.each([
		["analyzeFiles", "analyzeQuality", [["a.ts"]], "Failed to analyze quality"],
		["analyzePR", "analyzePRQuality", [3, ["b.ts"]], "Failed to analyze PR quality"],
	] as const)("%s shows the failure and passes it on", async (method, call, args, fallback) => {
		const { result } = renderHook(() => useQualityScore());
		quality[call].mockRejectedValueOnce(new Error("backend down"));
		await act(async () => {
			await expect((result.current[method] as (...a: unknown[]) => Promise<unknown>)(...args)).rejects.toThrow("backend down");
		});
		expect(result.current).toMatchObject({ error: "backend down", isLoading: false });
		quality[call].mockRejectedValueOnce("not an error");
		await act(async () => {
			await expect((result.current[method] as (...a: unknown[]) => Promise<unknown>)(...args)).rejects.toBe("not an error");
		});
		expect(result.current.error).toBe(fallback);
	});
});
