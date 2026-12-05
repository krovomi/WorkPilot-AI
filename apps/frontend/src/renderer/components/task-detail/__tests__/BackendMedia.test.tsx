/**
 * @vitest-environment jsdom
 */
/** A backend file is not downloadable until main has read it; a usable URL is at once. */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const localBackendObjectUrl = vi.fn();
vi.mock("../../../lib/local-backend", () => ({
	localBackendObjectUrl: (url: string, signal: AbortSignal) => localBackendObjectUrl(url, signal),
}));

import { BackendDownloadLink } from "../BackendMedia";

afterEach(() => {
	cleanup();
	localBackendObjectUrl.mockReset();
});

describe("BackendDownloadLink", () => {
	it("is disabled while the backend file is being read", () => {
		localBackendObjectUrl.mockReturnValue(new Promise(() => undefined));
		render(
			<BackendDownloadLink href="/api/verify/trace.zip" fileName="trace.zip">
				trace
			</BackendDownloadLink>,
		);
		const link = screen.getByText("trace");
		expect(link).toHaveAttribute("aria-disabled", "true");
		expect(link).not.toHaveAttribute("href");
		expect(link).toHaveAttribute("download", "trace.zip");
	});

	it("links a usable URL at once", () => {
		render(
			<BackendDownloadLink href="data:text/plain,hi" fileName="hi.txt">
				hi
			</BackendDownloadLink>,
		);
		const link = screen.getByText("hi");
		expect(link).toHaveAttribute("href", "data:text/plain,hi");
		expect(link).not.toHaveAttribute("aria-disabled");
		expect(localBackendObjectUrl).not.toHaveBeenCalled();
	});
});
