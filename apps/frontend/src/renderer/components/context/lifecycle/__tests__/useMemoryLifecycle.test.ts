/**
 * @vitest-environment jsdom
 */
/** The memory lifecycle is read for a project only, and a failed read says so. */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMemoryLifecycle } from "../useMemoryLifecycle";

const getMemoryLifecycle = vi.fn();

afterEach(() => {
	getMemoryLifecycle.mockReset();
});

function install() {
	(window as unknown as { electronAPI: unknown }).electronAPI = { getMemoryLifecycle };
}

describe("useMemoryLifecycle", () => {
	it("reads nothing before a project is open", async () => {
		install();
		const { result } = renderHook(() => useMemoryLifecycle(""));
		await result.current.reload();
		expect(getMemoryLifecycle).not.toHaveBeenCalled();
		expect(result.current.loading).toBe(false);
	});

	it("names the failure the main gives, or a generic one when the bridge throws", async () => {
		install();
		getMemoryLifecycle.mockResolvedValueOnce({ success: false, error: "no brain" });
		const { result } = renderHook(() => useMemoryLifecycle("p1"));
		await waitFor(() => expect(result.current.error).toBe("no brain"));
		getMemoryLifecycle.mockRejectedValueOnce(new Error("closed"));
		await result.current.reload();
		await waitFor(() => expect(result.current.error).toBe("failed"));
		expect(result.current.loading).toBe(false);
	});
});
