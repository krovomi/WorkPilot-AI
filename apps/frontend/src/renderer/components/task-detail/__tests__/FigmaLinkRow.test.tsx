/** @vitest-environment jsdom */
/**
 * FigmaLinkRow: a Figma link sent to the backend, then what came back — the
 * frames attached (with what was left out or masked), a reason it was refused,
 * or a request that never got an answer.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import type { FigmaImportResult } from "../../../lib/agent-tools-api";

const h = vi.hoisted(() => ({ link: vi.fn(), load: vi.fn() }));

vi.mock("../../../lib/agent-tools-api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../lib/agent-tools-api")>()),
	linkFigmaMockup: h.link,
}));
vi.mock("../../../stores/docintel-store", () => ({
	useDocintelStore: (select: (s: unknown) => unknown) => select({ load: h.load }),
}));

import { FigmaLinkRow, figmaStatusKey } from "../FigmaLinkRow";

const task = { id: "t1", specId: "001-shop", specsPath: "/p/specs/001" } as unknown as Task;
const query = { specDir: "/p/specs/001", projectDir: "/p", specId: "001-shop" };

function result(over: Partial<FigmaImportResult> = {}): FigmaImportResult {
	return { status: "imported", path: "attachments/home.figma.json", file_key: "k", frames: 3, texts: 12, withheld: 0, secrets: [], ...over };
}

function link(url: string) {
	fireEvent.change(screen.getByRole("textbox", { name: "Figma link" }), { target: { value: url } });
	fireEvent.click(screen.getByRole("button", { name: "Link" }));
}

beforeEach(() => {
	h.link.mockReset();
	h.load.mockReset();
	render(<FigmaLinkRow task={task} projectPath="/p" />);
});
afterEach(cleanup);

describe("FigmaLinkRow", () => {
	it("needs a link before it can send one", () => {
		expect(screen.getByRole("button", { name: "Link" })).toBeDisabled();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
		expect(screen.getByRole("button", { name: "Link" })).toBeDisabled();
	});

	it("attaches the frames, clears the field and reloads the task's documents", async () => {
		h.link.mockResolvedValue({ ok: true, data: { result: result() } });
		link("  https://figma.com/file/k  ");
		expect(
			await screen.findByText("3 frame(s), 12 label(s) attached as attachments/home.figma.json."),
		).toBeInTheDocument();
		expect(h.link).toHaveBeenCalledWith(query, "https://figma.com/file/k");
		expect(h.load).toHaveBeenCalledWith({ taskId: "t1", ...query });
		expect(screen.getByRole("textbox")).toHaveValue("");
	});

	it("says which frames were left out and which secrets were masked", async () => {
		h.link.mockResolvedValue({ ok: true, data: { result: result({ withheld: 2, secrets: ["token", "email"] }) } });
		link("https://figma.com/file/k");
		expect(await screen.findByText(/2 frames left out: their labels read like instructions\./)).toBeInTheDocument();
		expect(screen.getByText(/Masked: token, email\./)).toBeInTheDocument();
	});

	it("explains a refused link and keeps it in the field", async () => {
		h.link.mockResolvedValue({ ok: true, data: { result: result({ status: "no-token" }) } });
		link("https://figma.com/file/k");
		expect(await screen.findByText("No Figma token for this project (Settings → Figma).")).toBeInTheDocument();
		expect(h.load).not.toHaveBeenCalled();
		expect(screen.getByRole("textbox")).toHaveValue("https://figma.com/file/k");
	});

	it("says the link failed when the backend does not answer", async () => {
		h.link.mockResolvedValue({ ok: false, error: "offline" });
		link("https://figma.com/file/k");
		expect(await screen.findByText("The mockup could not be linked.")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Link" })).toBeEnabled();
	});
});

describe("figmaStatusKey", () => {
	it.each([
		["airgap", "airgap"],
		["http-403", "http"],
		["something-new", "failed"],
	])("maps %s to %s", (status, key) => {
		expect(figmaStatusKey(status)).toBe(key);
	});
});
