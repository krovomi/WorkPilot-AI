/**
 * One published copy of a capture as a `data:` URL: read once, kept in a
 * bounded memory, failed when the bridge or the read fails, and an answer for
 * a file left behind is dropped.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCaptureImageCache, useCaptureImage } from "./useCaptureImage";

const getTaskCaptureImage = vi.fn();
const png = (base64: string) => ({ success: true, data: { base64, mimeType: "image/png" } });
const original = globalThis.electronAPI;

beforeEach(() => {
	clearCaptureImageCache();
	getTaskCaptureImage.mockReset();
	getTaskCaptureImage.mockImplementation(async (_task: string, file: string) => png(file));
	Object.defineProperty(globalThis, "electronAPI", {
		value: { getTaskCaptureImage },
		writable: true,
		configurable: true,
	});
});
afterEach(() => {
	Object.defineProperty(globalThis, "electronAPI", { value: original, writable: true, configurable: true });
});

describe("useCaptureImage", () => {
	it("has no image without a file", () => {
		const { result } = renderHook(() => useCaptureImage("t1", undefined));
		expect(result.current).toEqual({ source: null, failed: false });
		expect(getTaskCaptureImage).not.toHaveBeenCalled();
	});

	it("reads a copy once, then serves it from memory", async () => {
		const first = renderHook(() => useCaptureImage("t1", "a.png", "v1"));
		await waitFor(() => expect(first.result.current.source).toBe("data:image/png;base64,a.png"));
		first.unmount();
		const again = renderHook(() => useCaptureImage("t1", "a.png", "v1"));
		expect(again.result.current.source).toBe("data:image/png;base64,a.png");
		expect(getTaskCaptureImage).toHaveBeenCalledTimes(1);
	});

	it("uses the remembered copy when the file changes back", async () => {
		const { result, rerender } = renderHook(({ file }) => useCaptureImage("t1", file), {
			initialProps: { file: "a.png" as string | undefined },
		});
		await waitFor(() => expect(result.current.source).toContain("a.png"));
		rerender({ file: undefined });
		expect(result.current).toEqual({ source: null, failed: false });
		rerender({ file: "a.png" });
		await waitFor(() => expect(result.current.source).toContain("a.png"));
		expect(getTaskCaptureImage).toHaveBeenCalledTimes(1);
	});

	it("forgets the oldest copy past 48", async () => {
		for (let index = 0; index < 49; index += 1) {
			const hook = renderHook(() => useCaptureImage("t1", `${index}.png`));
			await waitFor(() => expect(hook.result.current.source).not.toBeNull());
			hook.unmount();
		}
		renderHook(() => useCaptureImage("t1", "48.png"));
		renderHook(() => useCaptureImage("t1", "0.png"));
		await waitFor(() => expect(getTaskCaptureImage).toHaveBeenCalledTimes(50));
		expect(getTaskCaptureImage).toHaveBeenLastCalledWith("t1", "0.png");
	});

	it("fails without the bridge, on a refusal and on a rejected read", async () => {
		Object.defineProperty(globalThis, "electronAPI", { value: {}, writable: true, configurable: true });
		const noBridge = renderHook(() => useCaptureImage("t1", "a.png"));
		expect(noBridge.result.current).toEqual({ source: null, failed: true });
		noBridge.unmount();

		Object.defineProperty(globalThis, "electronAPI", {
			value: { getTaskCaptureImage },
			writable: true,
			configurable: true,
		});
		getTaskCaptureImage.mockResolvedValueOnce({ success: false, error: "not listed" });
		const refused = renderHook(() => useCaptureImage("t1", "b.png"));
		await waitFor(() => expect(refused.result.current.failed).toBe(true));

		getTaskCaptureImage.mockRejectedValueOnce(new Error("gone"));
		const rejected = renderHook(() => useCaptureImage("t1", "c.png"));
		await waitFor(() => expect(rejected.result.current.failed).toBe(true));
	});

	it("drops the answer or the failure for a file it no longer shows", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (error: unknown) => void = () => undefined;
		getTaskCaptureImage
			.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
			.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
		const { result, rerender } = renderHook(({ file }) => useCaptureImage("t1", file), {
			initialProps: { file: "slow.png" },
		});
		rerender({ file: "late.png" });
		rerender({ file: "other.png" });
		await act(async () => {
			answer(png("slow"));
			fail(new Error("late"));
		});
		await waitFor(() => expect(result.current.source).toBe("data:image/png;base64,other.png"));
		expect(result.current.failed).toBe(false);
	});
});
