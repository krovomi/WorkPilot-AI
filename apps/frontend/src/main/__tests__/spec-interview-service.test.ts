/**
 * The questions asked before a task is planned: the spec and the app's
 * language in the prompt with the nine areas to sweep, and the model's answer
 * read leniently into at most five questions, or none when it is unusable.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	answer: "[]" as string | null,
	asked: [] as Record<string, unknown>[],
}));

vi.mock("../python-detector", () => ({
	getValidatedPythonPath: (requested: string) => (requested.startsWith("/tmp") ? "python3" : requested),
}));

vi.mock("../oneshot-llm", () => ({
	runOneShotLLM: async (options: Record<string, unknown>) => {
		h.asked.push(options);
		return h.answer;
	},
}));

import { SpecInterviewService, specInterviewService } from "../spec-interview-service";

let service: SpecInterviewService;

beforeEach(() => {
	h.answer = "[]";
	h.asked = [];
	service = new SpecInterviewService();
});

describe("the prompt", () => {
	it("holds the spec, the nine areas and the app's language", async () => {
		service.configure("/tmp/evil/python", "/backend");
		service.configure();
		await service.generateQuestions("Export the board to CSV", "fr");
		const [asked] = h.asked;
		expect(asked).toMatchObject({
			pythonPath: "python3",
			autoBuildSourcePath: "/backend",
			timeoutMs: 90000,
			debugLabel: "SpecInterview",
			systemPrompt: "You output ONLY valid JSON. No prose, no markdown fences.",
		});
		const prompt = String(asked.prompt);
		expect(prompt).toContain("---\nExport the board to CSV\n---");
		expect(prompt).toContain("Write the questions in French.");
		expect(prompt.match(/^ {2}- /gm)).toHaveLength(9);

		await new SpecInterviewService().generateQuestions("x", "de");
		expect(String(h.asked[1].prompt)).toContain("Write the questions in English.");
		expect(h.asked[1].pythonPath).toBeUndefined();
		expect(h.asked[1].autoBuildSourcePath).toBeUndefined();
	});
});

describe("the questions", () => {
	const ask = async (answer: string | null) => {
		h.answer = answer;
		return service.generateQuestions("spec", "en");
	};

	it("are read from the array in the answer, numbered, trimmed and at most five", async () => {
		const items = [
			{ question: "  Which columns?  ", rationale: " Shapes the file ", suggestion: " All visible ones " },
			{ question: "Which separator?", rationale: "   ", suggestion: 3 },
			"not an object",
			null,
			{ question: "" },
			{ rationale: "no question" },
			{ question: "Q3" },
			{ question: "Q4" },
			{ question: "Q5" },
			{ question: "Q6" },
		];
		expect(await ask(`Sure! Here they are:\n\`\`\`json\n${JSON.stringify(items)}\n\`\`\``)).toEqual([
			{ id: "q1", question: "Which columns?", rationale: "Shapes the file", suggestion: "All visible ones" },
			{ id: "q2", question: "Which separator?", rationale: undefined, suggestion: undefined },
			{ id: "q5", question: "Q3", rationale: undefined, suggestion: undefined },
			{ id: "q6", question: "Q4", rationale: undefined, suggestion: undefined },
			{ id: "q7", question: "Q5", rationale: undefined, suggestion: undefined },
		]);
	});

	it("are none when the answer is empty, not an array, broken or has no question", async () => {
		expect(await ask(null)).toBeNull();
		expect(await ask("I have no questions.")).toBeNull();
		expect(await ask("] backwards [")).toBeNull();
		expect(await ask("[{ not json ]")).toBeNull();
		expect(await ask('{"wrapped": [1, 2]}')).toBeNull();
		expect(await ask('[{"question": "   "}]')).toBeNull();
		expect(await ask('[[1], {"question": 4}]')).toEqual([
			{ id: "q2", question: "4", rationale: undefined, suggestion: undefined },
		]);
	});
});

it("exports a shared instance", () => {
	expect(specInterviewService).toBeInstanceOf(SpecInterviewService);
});
