/** Settings, Sandbox: the microVM status line, read again on demand, and unknown when the check fails. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MicrovmSettings } from "../MicrovmSettings";

const microvm = { enabled: true, memoryGb: 0, cpus: 0, cliAgents: false };

afterEach(() => {
	delete (window as { electronAPI?: unknown }).electronAPI;
});

describe("MicrovmSettings", () => {
	it("says the status is unknown when the check fails, then shows it once a check answers", async () => {
		const getMicrovmStatus = vi
			.fn()
			.mockRejectedValueOnce(new Error("sbx crashed"))
			.mockResolvedValueOnce({ installed: true, ready: true, version: "0.4", vms: 2 });
		(window as { electronAPI?: unknown }).electronAPI = { getMicrovmStatus };
		render(<MicrovmSettings microvm={microvm} onChange={vi.fn()} />);
		await waitFor(() => expect(getMicrovmStatus).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.getByTestId("microvm-status")).toHaveTextContent("Not checked yet."));
		fireEvent.click(await screen.findByRole("button", { name: /Check/ }));
		await waitFor(() => expect(screen.getByTestId("microvm-status")).toHaveTextContent("sbx 0.4 is ready"));
	});
});
