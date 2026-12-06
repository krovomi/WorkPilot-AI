/**
 * Names, groups and readable forms of the spec folder's files (tab
 * « Documents de travail »).
 */
import { describe, expect, it } from "vitest";
import {
	describeWorkingDoc,
	groupWorkingDocs,
	isTooLargeError,
	looksBinary,
	parseJson,
	parsePlan,
	parseRequest,
} from "../working-docs-model";

const SPECS = "/repo/.workpilot/specs/001-test";

function file(relPath: string) {
	return { path: `${SPECS}/${relPath}`, relPath };
}

describe("describeWorkingDoc", () => {
	it("names the pipeline's documents and offers their readable form", () => {
		expect(describeWorkingDoc(file("requirements.json"))).toMatchObject({
			knownId: "request",
			group: "request",
			icon: "request",
			readable: "request",
			binary: false,
			fileName: "requirements.json",
		});
		expect(describeWorkingDoc(file("implementation_plan.json"))).toMatchObject({
			knownId: "plan",
			group: "approach",
			readable: "plan",
		});
		expect(describeWorkingDoc(file("spec.md"))).toMatchObject({
			knownId: "spec",
			group: "request",
			readable: "markdown",
		});
		expect(describeWorkingDoc(file("context.json"))).toMatchObject({
			knownId: "context",
			readable: "json",
		});
		expect(describeWorkingDoc(file("qa_report.md"))).toMatchObject({
			knownId: "qaReport",
			group: "other",
			icon: "report",
		});
	});

	it("keeps the file name of any other file, whatever wrote it", () => {
		expect(describeWorkingDoc(file("CLAUDE_NOTES.md"))).toMatchObject({
			knownId: null,
			group: "other",
			icon: "markdown",
			readable: "markdown",
		});
		expect(describeWorkingDoc(file("graph_hints.json"))).toMatchObject({
			knownId: null,
			icon: "json",
			readable: "json",
		});
		expect(describeWorkingDoc(file("run.log"))).toMatchObject({
			icon: "text",
			readable: null,
			binary: false,
		});
		expect(describeWorkingDoc(file("Makefile"))).toMatchObject({
			icon: "text",
			readable: null,
		});
		expect(describeWorkingDoc(file("shot.PNG"))).toMatchObject({
			icon: "binary",
			readable: null,
			binary: true,
		});
	});

	it("names a known file only at the folder's root, with \\ read as /", () => {
		const nested = describeWorkingDoc({
			path: `${SPECS}\\workflow\\spec.md`,
			relPath: "workflow\\spec.md",
		});
		expect(nested).toMatchObject({
			relPath: "workflow/spec.md",
			fileName: "spec.md",
			knownId: null,
			group: "other",
			readable: "markdown",
		});
	});
});

describe("groupWorkingDocs", () => {
	it("orders the groups, the known documents in the pipeline's order, then the others", () => {
		const groups = groupWorkingDocs(
			[
				"zeta.txt",
				"workflow/plan.md",
				"complexity_assessment.json",
				"spec.md",
				"alpha.json",
				"implementation_plan.json",
				"requirements.json",
				"qa_report.md",
			].map(file),
		);
		expect(
			groups.map(({ group, docs }) => [group, docs.map((d) => d.relPath)]),
		).toEqual([
			["request", ["requirements.json", "spec.md"]],
			["approach", ["implementation_plan.json", "complexity_assessment.json"]],
			["other", ["qa_report.md", "alpha.json", "zeta.txt", "workflow/plan.md"]],
		]);
	});

	it("leaves the empty groups out", () => {
		expect(groupWorkingDocs([file("notes.md")]).map((g) => g.group)).toEqual([
			"other",
		]);
		expect(groupWorkingDocs([])).toEqual([]);
	});
});

describe("looksBinary and isTooLargeError", () => {
	it("tells text from bytes that are not text", () => {
		expect(looksBinary("hello")).toBe(false);
		expect(looksBinary("")).toBe(false);
		expect(looksBinary("PNG\u0000\u0001")).toBe(true);
		expect(looksBinary("��ab")).toBe(true);
		// One stray replacement character in a long text is still text.
		expect(looksBinary(`${"a".repeat(100)}�`)).toBe(false);
	});

	it("recognises the main process's size refusal", () => {
		expect(isTooLargeError("File too large (max 1MB)")).toBe(true);
		expect(isTooLargeError("ENOENT")).toBe(false);
	});
});

describe("parsePlan", () => {
	it("reads phases of steps with their state and files", () => {
		const plan = parsePlan(
			JSON.stringify({
				feature: "Export CSV",
				updated_at: "2026-12-06T10:24:00Z",
				phases: [
					{
						name: "Build",
						subtasks: [
							{
								id: "1.1",
								description: "Create the use case",
								status: "completed",
								files_changed: ["src/a.cs"],
								files_to_modify: ["ignored.cs"],
							},
							{
								id: "1.2",
								title: "Expose the endpoint",
								status: "weird",
								files_to_create: ["src/b.cs"],
								files_to_modify: ["src/c.cs"],
								files: [{ name: "src/d.cs" }, 3, ""],
							},
							null,
						],
					},
					{ title: "Check", chunks: [{ status: "in_progress" }] },
					{ subtasks: "nope" },
					"not a phase",
				],
				final_acceptance: ["All green", { description: "Docs updated" }, 7],
			}),
		);
		expect(plan).toEqual({
			title: "Export CSV",
			updatedAt: "2026-12-06T10:24:00Z",
			stepCount: 3,
			finalAcceptance: ["All green", "Docs updated"],
			phases: [
				{
					key: "p0",
					name: "Build",
					steps: [
						{
							key: "0.0",
							id: "1.1",
							description: "Create the use case",
							status: "completed",
							files: ["src/a.cs"],
						},
						{
							key: "0.1",
							id: "1.2",
							description: "Expose the endpoint",
							status: "pending",
							files: ["src/b.cs", "src/c.cs", "src/d.cs"],
						},
					],
				},
				{
					key: "p1",
					name: "Check",
					steps: [
						{
							key: "1.0",
							id: "1",
							description: "",
							status: "in_progress",
							files: [],
						},
					],
				},
				{ key: "p2", name: null, steps: [] },
			],
		});
	});

	it("takes the plan's title, and reads a plan without phases", () => {
		expect(parsePlan('{"title":"T","phases":"x"}')).toMatchObject({
			title: "T",
			phases: [],
			stepCount: 0,
			finalAcceptance: [],
			updatedAt: null,
		});
	});

	it("reads a step without a state as still to do", () => {
		expect(parsePlan('{"phases":[{"subtasks":[{}]}]}')?.phases[0].steps[0]).toMatchObject({
			status: "pending",
			description: "",
		});
	});

	it("refuses what is not a JSON object", () => {
		expect(parsePlan("{oops")).toBeNull();
		expect(parsePlan("[1,2]")).toBeNull();
		expect(parsePlan("null")).toBeNull();
	});
});

describe("parseRequest", () => {
	it("reads the known fields and keeps the others", () => {
		expect(
			parseRequest(
				JSON.stringify({
					task_description: "Add an export",
					display_description: "<p>Add an export</p>",
					workflow_type: "feature",
					acceptance_criteria: ["CSV has a header", { text: "UTF-8" }],
					additional_context: "Clean architecture",
					attached_images: [{ filename: "mock.png" }, "sketch.jpg", { path: "x" }, 4],
					jira_key: "PRJ-12",
				}),
			),
		).toEqual({
			description: "Add an export",
			workflowType: "feature",
			acceptanceCriteria: ["CSV has a header", "UTF-8"],
			additionalContext: "Clean architecture",
			attachments: ["mock.png", "sketch.jpg"],
			rest: { jira_key: "PRJ-12" },
		});
	});

	it("falls back to `description`, and reads a bare request", () => {
		expect(parseRequest('{"description":"Fix it","attached_images":"x"}')).toEqual({
			description: "Fix it",
			workflowType: null,
			acceptanceCriteria: [],
			additionalContext: null,
			attachments: [],
			rest: {},
		});
		expect(parseRequest('{"task_description":"  "}')?.description).toBeNull();
		expect(parseRequest("[]")).toBeNull();
	});
});

describe("parseJson", () => {
	it("parses JSON, or answers undefined", () => {
		expect(parseJson('{"a":1}')).toEqual({ a: 1 });
		expect(parseJson("{oops")).toBeUndefined();
	});
});
