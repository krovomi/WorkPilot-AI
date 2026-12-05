/**
 * @vitest-environment jsdom
 */
/** Copying a failure's message: done, said for two seconds, and quiet when no clipboard works. */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task } from "../../../../shared/types";
import { TaskFailureBanner } from "../TaskFailureBanner";

const task = { id: "task-1", status: "error", errorMessage: "  Build broke  " } as Task;

function setClipboard(value: unknown) {
	Object.defineProperty(navigator, "clipboard", { value, configurable: true });
}

afterEach(() => {
	vi.useRealTimers();
	setClipboard(undefined);
});

describe("TaskFailureBanner copy", () => {
	it("copies the trimmed message and says so for two seconds", async () => {
		vi.useFakeTimers();
		const writeText = vi.fn().mockResolvedValue(undefined);
		setClipboard({ writeText });
		render(<TaskFailureBanner task={task} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await act(async () => {
			await Promise.resolve();
		});
		expect(writeText).toHaveBeenCalledWith("Build broke");
		expect(screen.getByText("Copied")).toBeInTheDocument();
		act(() => {
			vi.advanceTimersByTime(2000);
		});
		expect(screen.queryByText("Copied")).toBeNull();
	});

	it("stays as it was when the clipboard refuses", async () => {
		setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
		render(<TaskFailureBanner task={task} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		await act(async () => {
			await Promise.resolve();
		});
		expect(screen.queryByText("Copied")).toBeNull();
		expect(screen.getByRole("alert")).toBeInTheDocument();
	});

	it("does nothing without a clipboard", () => {
		setClipboard(undefined);
		render(<TaskFailureBanner task={task} />);
		fireEvent.click(screen.getByRole("button", { name: "Copy" }));
		expect(screen.queryByText("Copied")).toBeNull();
	});
});
