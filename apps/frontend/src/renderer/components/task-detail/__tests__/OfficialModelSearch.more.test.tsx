/** @vitest-environment jsdom */
/**
 * OfficialModelSearch, the rest: a search the library refuses or answers
 * with nothing usable, a search that never answers (given up after twelve
 * seconds), an answer that arrives after the box changed or closed, moving
 * through the results both ways, and closing the dialog.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/local-backend", () => ({ localBackendFetch: fetchMock }));

import { OfficialModelSearch } from "../OfficialModelSearch";

const official = (value: string) => ({ value, source: `https://ollama.com/library/${value}` });
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => {
	fetchMock.mockReset();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("OfficialModelSearch", () => {
	it.each([
		["refuses the search", reply({}, false)],
		["answers without a list", reply({ models: "qwen3" })],
	])("fails closed when the library %s", async (_label, answer) => {
		fetchMock.mockResolvedValue(answer);
		render(<OfficialModelSearch onSelect={vi.fn()} onClose={vi.fn()} />);
		expect(await screen.findByRole("alert")).toHaveTextContent("tasks:logs.model.searchError");
	});

	it("keeps only models named and linked like the official library's", async () => {
		fetchMock.mockResolvedValue(
			reply({
				models: [
					official("llama3"),
					{ value: "evil", source: "https://example.com/evil" },
					{ value: "bad name!", source: "https://ollama.com/library/bad name!" },
					{ value: 42, source: "" },
				],
			}),
		);
		render(<OfficialModelSearch onSelect={vi.fn()} onClose={vi.fn()} />);
		expect(await screen.findByRole("option", { name: "llama3" })).toBeInTheDocument();
		expect(screen.getAllByRole("option")).toHaveLength(1);
	});

	it("says there is nothing when the library finds nothing", async () => {
		fetchMock.mockResolvedValue(reply({ models: [] }));
		render(<OfficialModelSearch onSelect={vi.fn()} onClose={vi.fn()} />);
		expect(await screen.findByText("tasks:logs.model.searchEmpty")).toBeInTheDocument();
		fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
		expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-activedescendant");
	});

	it("moves through the results both ways, wrapping, and ignores other keys", async () => {
		fetchMock.mockResolvedValue(reply({ models: [official("a1"), official("b2"), official("c3")] }));
		const select = vi.fn();
		render(<OfficialModelSearch onSelect={select} onClose={vi.fn()} />);
		await screen.findByRole("option", { name: "a1" });
		const box = screen.getByRole("combobox");
		fireEvent.keyDown(box, { key: "ArrowUp" });
		expect(screen.getByRole("option", { name: "c3" })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(box, { key: "ArrowDown" });
		fireEvent.keyDown(box, { key: "ArrowDown" });
		fireEvent.keyDown(box, { key: "Tab" });
		fireEvent.keyDown(box, { key: "Enter" });
		expect(select).toHaveBeenCalledWith("b2");
	});

	it("gives up a search that does not answer within twelve seconds", async () => {
		vi.useFakeTimers();
		fetchMock.mockImplementation((...args: unknown[]) => {
			const { signal } = args[1] as { signal: AbortSignal };
			return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
		});
		render(<OfficialModelSearch onSelect={vi.fn()} onClose={vi.fn()} />);
		await act(async () => vi.advanceTimersByTimeAsync(12_000));
		expect(screen.getByRole("alert")).toHaveTextContent("tasks:logs.model.searchError");
	});

	it("drops the answer to a query the box no longer holds, and any answer once closed", async () => {
		let answers: ((v: unknown) => void)[] = [];
		fetchMock.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
		const view = render(<OfficialModelSearch onSelect={vi.fn()} onClose={vi.fn()} />);
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "qw" } });
		await act(async () => answers[0](reply({ models: [official("old")] })));
		expect(screen.queryByRole("option", { name: "old" })).toBeNull();
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		view.unmount();
		await act(async () => answers[1](reply({}, false)));
		answers = [];
	});

	it("closes on Escape", async () => {
		fetchMock.mockResolvedValue(reply({ models: [] }));
		const onClose = vi.fn();
		render(<OfficialModelSearch onSelect={vi.fn()} onClose={onClose} />);
		fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});
});
