/** @vitest-environment jsdom */
/**
 * DocumentInsightsCard, one line per kind of attachment: what each reading
 * outcome says (withheld, masked, diagram, text, scanned PDF, image, skipped
 * file), the traces and builds that point nowhere yet, the proposed ADRs and
 * the code checks with nothing to report. The translation echoes each key with
 * its values, so a line shows which sentence it chose and with what.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types";

const h = vi.hoisted(() => ({ fetch: vi.fn() }));

vi.mock("../../../lib/agent-tools-api", () => ({
	fetchDocintel: (...args: unknown[]) => h.fetch(...args),
	linkFigmaMockup: vi.fn(),
	fetchDocintelDrafts: () =>
		Promise.resolve({
			ok: true,
			data: {
				drafts: null,
				pending: 0,
				readable: [],
				pdfBackends: [],
				vision: { images: [], available: false, reason: "no-image" },
			},
		}),
}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}${JSON.stringify(options)}` : key,
		i18n: { language: "en" },
	}),
}));

import { useDocintelStore } from "../../../stores/docintel-store";
import { DocumentInsightsCard } from "../DocumentInsightsCard";

const task = { id: "t1", specId: "001-orders", specsPath: "/p/.workpilot/specs/001" } as unknown as Task;

const doc = (over: Record<string, unknown>) => ({
	path: "attachments/file",
	status: "text",
	engine: "text",
	reason: "",
	threat: "safe",
	secrets: [] as string[],
	described: false,
	nodeCount: 0,
	edgeCount: 0,
	diagnosis: null,
	pagesTotal: 0,
	pagesRead: 0,
	...over,
});

function answer(data: Record<string, unknown>) {
	return {
		ok: true as const,
		data: { documents: [], adrs: [], descriptionDiagnosis: null, figma: { configured: false }, ...data },
	};
}

beforeEach(() => {
	h.fetch.mockReset();
	useDocintelStore.setState({ byTask: {} });
});
afterEach(cleanup);

async function open(data: Record<string, unknown>) {
	h.fetch.mockResolvedValue(answer(data));
	render(<DocumentInsightsCard task={task} projectPath="/p" />);
	fireEvent.click(await screen.findByText("tasks:docintel.expand"));
}

const line = (name: string) => screen.getByText(name).closest("li") as HTMLElement;

describe("DocumentInsightsCard: what each attachment became", () => {
	it("says why a withheld attachment is held back, by kind of secret or by reason", async () => {
		await open({
			documents: [
				doc({ path: "attachments/a.png", status: "withheld", secrets: ["connection-string", "jwt"] }),
				doc({ path: "attachments/b.png", status: "withheld", reason: "unreadable" }),
				doc({ path: "attachments/c.png", status: "withheld" }),
			],
		});
		expect(line("a.png")).toHaveTextContent('detail.withheld{"kinds":"connection-string, jwt"}');
		expect(line("b.png")).toHaveTextContent(
			'detail.withheld{"kinds":"tasks:docintel.reason.unreadable{\\"defaultValue\\":\\"unreadable\\"}"}',
		);
		expect(line("c.png")).toHaveTextContent("tasks:docintel.reason.unknown");
		expect(line("a.png").querySelector(".lucide-eye-off")).not.toBeNull();
		expect(screen.getByText('tasks:docintel.badge.secrets{"count":1}')).toBeInTheDocument();
	});

	it("describes diagrams, whether read from the file or by a vision model", async () => {
		await open({
			documents: [
				doc({ path: "attachments/board.png", status: "diagram", described: true, engine: "ollama", nodeCount: 5, edgeCount: 4 }),
				doc({ path: "attachments/archi.drawio", status: "diagram", engine: "drawio", nodeCount: 3, edgeCount: 2 }),
			],
		});
		expect(line("board.png")).toHaveTextContent(
			'detail.whiteboardDiagram{"engine":"ollama","nodes":5,"edges":4}',
		);
		expect(line("archi.drawio")).toHaveTextContent('detail.diagram{"engine":"drawio","nodes":3,"edges":2}');
		expect(line("archi.drawio")).toHaveTextContent("tasks:docintel.status.diagram");
	});

	it("says how a text was read, with the pages of a PDF", async () => {
		await open({
			documents: [
				doc({ path: "attachments/shot.png", described: true, engine: "llava" }),
				doc({ path: "attachments/notes.md" }),
				doc({ path: "attachments/blank.txt", engine: "" }),
				doc({ path: "attachments/spec.pdf", engine: "tesseract", pagesTotal: 12, pagesRead: 10 }),
			],
		});
		expect(line("shot.png")).toHaveTextContent('detail.described{"engine":"llava"}');
		expect(line("notes.md")).toHaveTextContent("— tasks:docintel.detail.text");
		expect(line("blank.txt")).toHaveTextContent("— tasks:docintel.detail.text");
		expect(line("spec.pdf")).toHaveTextContent(
			'detail.ocr{"engine":"tesseract"} — tasks:docintel.detail.pages{"read":10,"total":12}',
		);
	});

	it("says what was done with scanned and unreadable PDFs and other documents", async () => {
		await open({
			documents: [
				doc({ path: "attachments/scan.pdf", status: "document", reason: "scanned-pdf", pagesTotal: 3 }),
				doc({ path: "attachments/scan2.pdf", status: "document", reason: "scanned-pdf-no-ocr", pagesTotal: 4 }),
				doc({ path: "attachments/doc.pdf", status: "document", reason: "no-pdf-backend" }),
				doc({ path: "attachments/sheet.xlsx", status: "document", reason: "" }),
			],
		});
		expect(line("scan.pdf")).toHaveTextContent('detail.scannedPdf{"count":3}');
		expect(line("scan2.pdf")).toHaveTextContent('detail.scannedPdfUnread{"count":4,"reason":"tasks:docintel.reason.no-ocr');
		expect(line("doc.pdf")).toHaveTextContent("— tasks:docintel.detail.noPdfBackend");
		expect(line("sheet.xlsx")).toHaveTextContent("— tasks:docintel.detail.document");
	});

	it("says why an image or a file was given as is or skipped", async () => {
		await open({
			documents: [
				doc({ path: "attachments/photo.jpg", status: "image", reason: "no-ocr" }),
				doc({ path: "attachments/app.bin", status: "skipped", reason: "binary" }),
				doc({ path: "readme", status: "skipped", reason: "too-large" }),
			],
		});
		expect(line("photo.jpg")).toHaveTextContent('detail.image{"reason":"tasks:docintel.reason.no-ocr');
		expect(line("app.bin")).toHaveTextContent('detail.skipped{"reason":"tasks:docintel.reason.binary');
		expect(line("readme")).toHaveTextContent("tasks:docintel.reason.too-large");
	});

	it("adds the kinds of secret found in a text that is passed on", async () => {
		await open({
			documents: [
				doc({ path: "attachments/env.txt", secrets: ["aws-key"] }),
				doc({ path: "attachments/portal.png", status: "redacted", secrets: ["storage-key"], threat: "safe" }),
			],
		});
		expect(line("env.txt")).toHaveTextContent('— tasks:docintel.detail.secretsInText{"kinds":"aws-key"}');
		expect(line("portal.png")).toHaveTextContent('detail.redacted{"kinds":"storage-key"}');
		expect(line("portal.png")).not.toHaveTextContent("secretsInText");
		expect(line("portal.png").querySelector(".lucide-key-round")).not.toBeNull();
	});

	it("marks an attachment flagged by the injection guard", async () => {
		await open({ documents: [doc({ path: "attachments/odd.txt", threat: "suspect" })] });
		expect(line("odd.txt").querySelector(".lucide-shield-alert")).not.toBeNull();
	});
});

describe("DocumentInsightsCard: traces and builds", () => {
	it("names a trace without exception, and says when no frame is the project's", async () => {
		await open({
			documents: [
				doc({
					path: "attachments/crash.log",
					diagnosis: {
						trace: { exception: "", language: "java", projectFrames: 0, frameworkFrames: 7, top: null },
						ci: { errors: 0, codes: [], failingTests: 2 },
					},
				}),
			],
		});
		const crash = line("crash.log");
		expect(crash).toHaveTextContent(
			'diagnosis.notLocated{"exception":"tasks:docintel.diagnosis.trace","framework":7}',
		);
		expect(crash).toHaveTextContent('diagnosis.failingTests{"count":2}');
		expect(crash).not.toHaveTextContent("buildErrors");
		expect(screen.getByText('tasks:docintel.badge.diagnosed{"count":1}')).toBeInTheDocument();
	});

	it("shows nothing for a diagnosis that found neither trace nor failure", async () => {
		await open({
			documents: [
				doc({ path: "attachments/ci.log", diagnosis: { ci: { errors: 0, codes: [], failingTests: 0 } } }),
			],
		});
		expect(line("ci.log").querySelector(".lucide-bug")).toBeNull();
	});
});

describe("DocumentInsightsCard: ADRs and code checks", () => {
	it("lists a proposed ADR, marked as such, after the binding ones", async () => {
		await open({
			adrs: [
				{ id: "ADR-0002", title: "Event bus", status: "proposed", path: "docs/adr/0002.md", decision: "", binding: false },
				{ id: "ADR-0001", title: "Clean architecture", status: "accepted", path: "docs/adr/0001.md", decision: "", binding: true },
			],
		});
		const items = screen.getAllByRole("listitem").map((item) => item.textContent);
		expect(items[0]).toContain("ADR-0001");
		expect(items[1]).toContain("ADR-0002");
		expect(items[1]).toContain("tasks:docintel.adrs.proposed");
		expect(items[0]).not.toContain("adrs.proposed");
	});

	it("says an ERD matches the code, even without sequences or calls in the answer", async () => {
		await open({ erd: { diagrams: [], findings: 0, kinds: [], ambiguous: 0 } });
		expect(screen.getByText('tasks:docintel.badge.codeChecks{"count":1}')).toBeInTheDocument();
		expect(screen.getByText('tasks:docintel.code.erdClean{"diagram":""}')).toBeInTheDocument();
	});

	it.each([
		["naming its first diagram", [{ path: "docs/model.dbml", origin: "attachment" }], "model.dbml"],
		["without a diagram to name", [], ""],
	])("says an ERD has findings, %s", async (_name, diagrams, shown) => {
		await open({ erd: { diagrams, findings: 1, kinds: [], ambiguous: 0 } });
		expect(
			screen.getByText(`tasks:docintel.code.erdFindings{"count":1,"diagram":"${shown}"}`),
		).toBeInTheDocument();
	});

	it("says when an HTTP call has no test stack to land in", async () => {
		await open({
			erd: null,
			apiTests: [{ method: "GET", path: "/health", status: 200, origin: "openapi", destination: "", stack: "" }],
		});
		expect(screen.getByText('tasks:docintel.badge.codeChecks{"count":1}')).toBeInTheDocument();
		expect(screen.getByText("GET /health").closest("li")).toHaveTextContent("tasks:docintel.code.apiTestNoStack");
	});

	it("folds its details away again", async () => {
		await open({ adrs: [{ id: "ADR-1", title: "x", status: "accepted", path: "a", decision: "", binding: true }] });
		expect(screen.getByText("ADR-1")).toBeInTheDocument();
		fireEvent.click(screen.getByText("tasks:docintel.collapse"));
		expect(screen.queryByText("ADR-1")).toBeNull();
	});
});
