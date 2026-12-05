/**
 * @vitest-environment node
 *
 * Code to visual reads a file the renderer names and sends its content to
 * the model: only a file inside a registered project is read, links
 * resolved (rule S6).
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	project: "",
	prompts: [] as string[],
}));

vi.mock("../project-store", () => ({
	projectStore: { getProjects: () => [{ id: "p1", path: state.project }] },
}));

vi.mock("../oneshot-llm", () => ({
	runOneShotLLM: async ({ prompt }: { prompt: string }) => {
		state.prompts.push(prompt);
		return JSON.stringify({ nodes: [], edges: [], summary: "ok" });
	},
}));

const { visualProgrammingService } = await import("../visual-programming-service");

let base: string;
let outside: string;

function errors(): string[] {
	const seen: string[] = [];
	visualProgrammingService.on("error", (message: string) => seen.push(message));
	return seen;
}

beforeAll(() => {
	base = realpathSync(mkdtempSync(path.join(tmpdir(), "visual-prog-file-")));
	state.project = path.join(base, "repo");
	outside = path.join(base, "outside");
	mkdirSync(path.join(state.project, "src"), { recursive: true });
	mkdirSync(outside);
	writeFileSync(path.join(state.project, "src", "app.ts"), "export const inProject = 1;\n");
	writeFileSync(path.join(outside, "secret.txt"), "outside-content\n");
	symlinkSync(path.join(outside, "secret.txt"), path.join(state.project, "src", "link.ts"));
});

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
	state.prompts.length = 0;
	visualProgrammingService.removeAllListeners();
});

describe("code to visual", () => {
	it("reads a file of a registered project", async () => {
		const seen = errors();
		await visualProgrammingService.run({
			action: "code-to-visual",
			filePath: path.join(state.project, "src", "app.ts"),
		});

		expect(seen).toEqual([]);
		expect(state.prompts.join("\n")).toContain("inProject");
	});

	it.each([
		["a file outside every project", () => path.join(outside, "secret.txt")],
		["a link out of the project", () => path.join(state.project, "src", "link.ts")],
		["a relative name", () => "secret.txt"],
		["a folder", () => path.join(state.project, "src")],
	])("reads nothing for %s", async (_label, target) => {
		const seen = errors();
		await visualProgrammingService.run({ action: "code-to-visual", filePath: target() });

		expect(seen).toEqual(["File not found in an open project."]);
		expect(state.prompts).toEqual([]);
	});
});
