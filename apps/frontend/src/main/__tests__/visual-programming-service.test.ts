import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OneShotLLMOptions } from "../oneshot-llm";
import { record } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	llm: vi.fn(async (_options: OneShotLLMOptions): Promise<string | null> => null),
	project: "",
}));

vi.mock("../oneshot-llm", () => ({ runOneShotLLM: h.llm }));
vi.mock("../project-store", () => ({
	projectStore: { getProjects: () => [{ id: "p1", path: h.project }] },
}));

import {
	VisualProgrammingService,
	visualProgrammingService,
} from "../visual-programming-service";

const FILES = [
	{ filename: "a.ts", language: "typescript", content: "export const a = 1;" },
	{ filename: "b.ts", language: "typescript", content: "export const b = 2;" },
];

describe("VisualProgrammingService", () => {
	let service: VisualProgrammingService;
	let seen: Array<[string, ...unknown[]]>;

	beforeEach(() => {
		h.llm.mockReset().mockResolvedValue(null);
		service = new VisualProgrammingService();
		service.configure("py", "/backend");
		seen = record(service, "status", "error", "complete", "file", "writing");
	});

	describe("generate-code", () => {
		const diagram = JSON.stringify({
			diagramType: "architecture",
			nodes: [
				{ id: "n1", data: { label: "API", type: "service", framework: "Express" } },
				{},
			],
			edges: [{ source: "n1", target: "n2", data: { label: "calls" } }, {}],
		});

		it("builds the prompt from the diagram, streams files and completes with the answer", async () => {
			const answer = { files: FILES, summary: "two files", instructions: "run it" };
			h.llm.mockImplementation(async (options) => {
				const text = JSON.stringify(answer);
				options.onDelta?.(text.slice(0, 60));
				options.onDelta?.(text.slice(60));
				return `\`\`\`json\n${text}\n\`\`\``;
			});
			await service.run({ action: "generate-code", diagramJson: diagram, framework: "Node" });

			const options = h.llm.mock.calls[0][0];
			expect(options.pythonPath).toBe("py");
			expect(options.autoBuildSourcePath).toBe("/backend");
			expect(options.timeoutMs).toBe(300_000);
			expect(options.prompt).toContain("a architecture diagram");
			expect(options.prompt).toContain("[n1] API (type: service, framework: Express)");
			expect(options.prompt).toContain("[?] Unnamed (type: default, framework: )");
			expect(options.prompt).toContain("n1 → n2 [calls]");
			expect(options.prompt).toContain("? → ?");
			expect(options.prompt).toContain("## Target Framework / Technology\nNode");

			expect(seen.filter(([e]) => e === "file").map(([, f]) => f)).toEqual(FILES);
			expect(seen.at(-1)).toEqual(["complete", { action: "generate-code", data: answer }]);
			expect(seen.filter(([e]) => e === "status").map(([, s]) => s)).toEqual([
				"Analyzing diagram...",
				"Generating code...",
				"Parsing response...",
			]);
		});

		it("describes an empty diagram and leaves the framework to detection", async () => {
			h.llm.mockResolvedValue(`Here you go: {"files": [], "summary": "", "instructions": ""} hope it helps`);
			await service.run({ action: "generate-code", diagramJson: "{}" });
			const prompt = h.llm.mock.calls[0][0].prompt;
			expect(prompt).toContain("a flowchart diagram");
			expect(prompt).toContain("(no nodes)");
			expect(prompt).toContain("(no connections)");
			expect(prompt).toContain("Auto-detect from node labels");
			expect(seen.at(-1)).toEqual([
				"complete",
				{ action: "generate-code", data: { files: [], summary: "", instructions: "" } },
			]);
		});

		it("hands back the finished files of a run that ended without a parseable answer", async () => {
			h.llm.mockImplementation(async (options) => {
				const partial = `{"files": [${JSON.stringify(FILES[0])}, {"filename": "b.ts", "content": "unfinished`;
				options.onDelta?.(partial);
				return partial;
			});
			await service.run({ action: "generate-code", diagramJson: diagram });
			expect(seen).toContainEqual(["writing", "b.ts"]);
			expect(seen.at(-1)).toEqual([
				"complete",
				{
					action: "generate-code",
					data: { files: [FILES[0]], summary: "", instructions: "", truncated: true },
				},
			]);
		});

		it("reports an unparseable answer, and no answer at all", async () => {
			h.llm.mockResolvedValueOnce("not json at all");
			await service.run({ action: "generate-code", diagramJson: diagram });
			expect(seen.at(-1)).toEqual(["error", "Could not parse the model response as JSON."]);

			await service.run({ action: "generate-code", diagramJson: diagram });
			expect(seen.at(-1)?.[1]).toMatch(/^The model returned no output/);
		});

		it("refuses a missing or broken diagram", async () => {
			await service.run({ action: "generate-code" });
			expect(seen.at(-1)).toEqual(["error", "diagramJson is required for generate-code"]);
			await service.run({ action: "generate-code", diagramJson: "{oops" });
			expect(seen.at(-1)?.[1]).toMatch(/^Invalid diagram JSON: /);
			expect(h.llm).not.toHaveBeenCalled();
		});

		it("stops reporting once cancelled", async () => {
			h.llm.mockImplementation(async (options) => {
				expect(service.cancel()).toBe(true);
				options.onDelta?.(JSON.stringify({ files: FILES }));
				return JSON.stringify({ files: FILES, summary: "", instructions: "" });
			});
			await service.run({ action: "generate-code", diagramJson: diagram });
			expect(seen.map(([e]) => e)).toEqual(["status", "status"]);
		});
	});

	describe("code-to-visual", () => {
		let dir: string;
		let file: string;

		beforeEach(() => {
			dir = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-visual-prog-")));
			h.project = dir;
			file = path.join(dir, "service.py");
			writeFileSync(file, `import os\n${"#".repeat(9000)}`, "utf-8");
		});

		afterEach(() => {
			rmSync(dir, { recursive: true, force: true });
		});

		it("sends the file, cut to 8 000 characters, and completes with the diagram", async () => {
			const diagram = { nodes: [{ id: "a" }], edges: [], summary: "s" };
			h.llm.mockResolvedValue(JSON.stringify(diagram));
			await service.run({ action: "code-to-visual", filePath: file, projectPath: dir });
			const options = h.llm.mock.calls[0][0];
			expect(options.projectDir).toBe(dir);
			expect(options.timeoutMs).toBe(120_000);
			expect(options.prompt).toContain("## File: service.py");
			expect(options.prompt).toContain("import os");
			expect(options.prompt).not.toContain("#".repeat(8000));
			expect(seen.filter(([e]) => e === "status").map(([, s]) => s)).toEqual([
				"Analyzing service.py...",
				"Extracting structure...",
				"Parsing response...",
			]);
			expect(seen.at(-1)).toEqual(["complete", { action: "code-to-visual", data: diagram }]);
		});

		it("reports no answer, an unparseable answer, and stays silent once cancelled", async () => {
			await service.run({ action: "code-to-visual", filePath: file });
			expect(seen.at(-1)?.[1]).toMatch(/^The model returned no output/);

			h.llm.mockResolvedValueOnce("{nope");
			await service.run({ action: "code-to-visual", filePath: file });
			expect(seen.at(-1)).toEqual(["error", "Could not parse the model response as JSON."]);

			const before = seen.length;
			h.llm.mockImplementationOnce(async () => {
				service.cancel();
				return "{}";
			});
			await service.run({ action: "code-to-visual", filePath: file });
			expect(seen.slice(before).map(([e]) => e)).toEqual(["status", "status"]);
		});

		it("refuses a missing path, a missing file and a folder", async () => {
			await service.run({ action: "code-to-visual" });
			expect(seen.at(-1)).toEqual(["error", "filePath is required for code-to-visual"]);
			await service.run({ action: "code-to-visual", filePath: path.join(dir, "gone.py") });
			expect(seen.at(-1)).toEqual(["error", "File not found in an open project."]);
			const folder = path.join(dir, "folder");
			mkdirSync(folder);
			await service.run({ action: "code-to-visual", filePath: folder });
			expect(seen.at(-1)).toEqual(["error", "File not found in an open project."]);
			expect(h.llm).not.toHaveBeenCalled();
		});
	});

	it("turns a thrown failure into an error event", async () => {
		h.llm.mockRejectedValueOnce(new Error("runner exploded"));
		await service.run({ action: "generate-code", diagramJson: "{}" });
		expect(seen.at(-1)).toEqual(["error", "runner exploded"]);
		h.llm.mockRejectedValueOnce("not an error");
		await service.run({ action: "generate-code", diagramJson: "{}" });
		expect(seen.at(-1)).toEqual(["error", "Unknown error"]);
	});

	it("keeps its paths when configured with nothing, and exports a shared instance", async () => {
		service.configure();
		await service.run({ action: "generate-code", diagramJson: "{}" });
		expect(h.llm.mock.calls[0][0].pythonPath).toBe("py");
		expect(visualProgrammingService).toBeInstanceOf(VisualProgrammingService);
	});
});
