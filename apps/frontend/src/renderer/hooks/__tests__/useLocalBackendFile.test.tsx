import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocalBackendFile } from "../useLocalBackendFile";

const request = vi.fn();

beforeEach(() => {
	request.mockReset();
	vi.stubGlobal("electronAPI", { localBackendRequest: request });
	vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("useLocalBackendFile", () => {
	it("shows a backend file from a blob URL and releases it on unmount", async () => {
		request.mockResolvedValueOnce({ status: 200, contentType: "image/png", bytes: new Uint8Array([1]) });
		const { result, unmount } = renderHook(() => useLocalBackendFile("/api/verify/screenshot?index=0"));
		expect(result.current).toBeUndefined();
		await waitFor(() => expect(result.current).toBe("blob:file"));
		unmount();
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:file");
	});

	it("leaves a URL that is not a backend path as it is", () => {
		const { result } = renderHook(() => useLocalBackendFile("data:image/png;base64,AA=="));
		expect(result.current).toBe("data:image/png;base64,AA==");
		expect(request).not.toHaveBeenCalled();
	});

	it("shows nothing when the backend refuses the file", async () => {
		request.mockResolvedValueOnce({ status: 404, contentType: "application/json", text: "{}" });
		const { result } = renderHook(() => useLocalBackendFile("/api/verify/video"));
		await waitFor(() => expect(request).toHaveBeenCalled());
		expect(result.current).toBeUndefined();
	});

	it("releases a file that arrives after the view closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		request.mockImplementationOnce(
			() => new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const { unmount } = renderHook(() => useLocalBackendFile("/api/verify/screenshot?index=1"));
		// The answer is in, its bytes are still being read when the view closes.
		answer({ status: 200, contentType: "image/png", bytes: new Uint8Array([1]) });
		await Promise.resolve();
		await Promise.resolve();
		unmount();
		await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:file");
	});

	it("shows nothing when the request fails, and stays quiet once closed", async () => {
		request.mockRejectedValueOnce(new Error("bridge gone"));
		const { result } = renderHook(() => useLocalBackendFile("/api/verify/video"));
		await waitFor(() => expect(request).toHaveBeenCalled());
		await act(async () => {
			await Promise.resolve();
		});
		expect(result.current).toBeUndefined();

		let fail: (error: unknown) => void = () => undefined;
		request.mockImplementationOnce(
			() => new Promise((_resolve, reject) => {
				fail = reject;
			}),
		);
		const late = renderHook(() => useLocalBackendFile("/api/verify/other"));
		late.unmount();
		await act(async () => fail(new Error("late")));
		expect(late.result.current).toBeUndefined();
	});
});
