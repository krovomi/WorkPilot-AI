/**
 * Import Design against a stand-in runner (a real process): the image sent
 * through a scratch file, the request's options turned into arguments, the
 * phases and the result read from the runner's output, its failures, and the
 * generated files flagged when they would replace one of the project's.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	projects: new Map<string, { id: string; path: string }>(),
	python: null as string | null,
	source: "",
	openCard: null as { worktreePath: string } | null,
	language: "en",
}));

vi.mock("electron", () => ({
	app: { getPath: () => tmpdir(), getAppPath: () => tmpdir(), isPackaged: false },
}));
vi.mock("../project-store", () => ({
	projectStore: {
		getProject: (id: string) => h.projects.get(id),
		getProjects: () => [...h.projects.values()],
	},
}));
vi.mock("../python-env-manager", () => ({ pythonEnvManager: { getPythonPath: () => h.python } }));
vi.mock("../updater/path-resolver", () => ({ getEffectiveSourcePath: () => h.source }));
vi.mock("../utils/python-runner-env", () => ({
	pythonRunnerEnv: async () => ({ ...(process.env as Record<string, string>), STAND_IN_MARK: "design" }),
}));
vi.mock("../app-language", () => ({ getAppLanguage: () => h.language }));
vi.mock("../generated-review/review-card", () => ({ findOpenReviewCard: () => h.openCard }));
vi.mock("../generated-review/review-run", () => ({
	findLocalProject: (dir: string) => [...h.projects.values()].find((p) => p.path === dir),
	openReviewRun: () => Promise.reject(new Error("no review run in this test")),
}));

import { DesignToCodeService } from "../design-to-code-service";

const RUNNER = "design_to_code_runner.py";
const PNG = `data:image/png;base64,${Buffer.from("png-bytes").toString("base64")}`;

let backend: StandInBackend;
let service: DesignToCodeService;
let root: string;

beforeEach(() => {
	backend = standInBackend(RUNNER);
	h.python = backend.python;
	h.source = backend.dir;
	h.projects.clear();
	h.openCard = null;
	h.language = "en";
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "dtc-runner-")));
	service = new DesignToCodeService();
});

afterEach(() => {
	backend.cleanup();
	rmSync(root, { recursive: true, force: true });
});

describe("a run", () => {
	it("finds the backend, sends the image through a scratch file and passes each known option", async () => {
		backend.script({
			out: [
				'__DESIGN_TO_CODE_PHASE__:{"phase": "analyze", "index": 1, "total": 3}\n',
				"__DESIGN_TO_CODE_PHASE__:{broken\n",
				"chatter\n",
				'__DESIGN_TO_CODE_RESULT__:{"success": true, "generated_files": []}',
			],
		});
		const phases: unknown[] = [];
		const result = await service.run(
			{
				imageData: PNG,
				framework: "vue",
				style: "tailwind",
				sourceType: "wireframe",
				designSystemPath: "tokens.json",
				generateTests: false,
				useDesignTokens: false,
				customInstructions: "Use the brand colours",
			} as never,
			(p) => phases.push(p),
		);
		expect(result).toEqual({ success: true, generated_files: [] });
		expect(phases).toEqual([{ phase: "analyze", index: 1, total: 3 }]);

		const seen = backend.seen();
		const imagePath = seen.argv[seen.argv.indexOf("--image-path") + 1];
		expect(path.basename(imagePath)).toBe("design.png");
		expect(seen.files[imagePath]).toBe("png-bytes");
		expect(existsSync(path.dirname(imagePath))).toBe(false);
		expect(seen.argv[seen.argv.indexOf("--project-dir") + 1]).toBe(path.dirname(imagePath));
		expect(seen.argv.slice(seen.argv.indexOf("--framework"))).toEqual([
			"--framework",
			"vue",
			"--style",
			"tailwind",
			"--source-type",
			"wireframe",
			"--no-tests",
			"--no-tokens",
			"--instructions",
			"Use the brand colours",
		]);
		expect(seen.argv).not.toContain("--design-system-path");
		expect(seen.env.STAND_IN_MARK).toBe("design");
		expect(realpathSync(seen.cwd)).toBe(realpathSync(backend.dir));
	});

	it("names the image file after its type, and refuses data that is not a base64 image", async () => {
		backend.script({ out: ['__DESIGN_TO_CODE_RESULT__:{"success": true}\n'] });
		await service.run({ imageData: "data:image/webp;base64,AAAA" } as never);
		expect(backend.seen().argv.find((a) => a.endsWith(".webp"))).toBeDefined();
		await service.run({ imageData: "data:image/x-raw;base64,AAAA" } as never);
		expect(backend.seen().argv.find((a) => path.basename(a) === "design.png")).toBeDefined();

		await expect(service.run({ imageData: "not a data url" } as never)).rejects.toThrow(
			"Unsupported image data (expected a base64 data URL)",
		);
	});

	it("needs an image or a Figma link, and a backend that has the runner", async () => {
		await expect(service.run({} as never)).rejects.toThrow("Provide an image or a Figma URL.");
		await expect(service.run(undefined as never)).rejects.toThrow("Provide an image or a Figma URL.");

		const configured = new DesignToCodeService();
		configured.configure(path.join(root, "empty"));
		await expect(configured.run({ figmaUrl: "https://www.figma.com/file/x" } as never)).rejects.toThrow(
			"design_to_code_runner.py not found",
		);

		h.source = path.join(root, "nowhere");
		await expect(new DesignToCodeService().run({ figmaUrl: "x" } as never)).rejects.toThrow(
			"WorkPilot AI source not found. Cannot locate design_to_code_runner.py",
		);
	});

	it("falls back on the python command when the managed one is missing", async () => {
		h.python = path.join(root, "missing-python");
		backend.script({ out: ['__DESIGN_TO_CODE_RESULT__:{"success": true}\n'] });
		await service.run({ figmaUrl: "https://www.figma.com/file/x" } as never).then(
			() => undefined,
			(error: Error) => expect(error.message).toMatch(/^(Failed to start design-to-code runner|Design-to-code runner exited)/),
		);
	});

	it("reports the runner's own error, else its exit code and the end of its stderr", async () => {
		backend.script({ out: ["__DESIGN_TO_CODE_ERROR__:Figma token rejected\n"], code: 1 });
		await expect(service.run({ figmaUrl: "https://www.figma.com/file/x" } as never)).rejects.toThrow("Figma token rejected");

		backend.script({ out: ["__DESIGN_TO_CODE_RESULT__:{cut\n"], err: "Traceback: boom", code: 2 });
		await expect(service.run({ figmaUrl: "https://www.figma.com/file/x" } as never)).rejects.toThrow(
			"Design-to-code runner exited with code 2. Traceback: boom",
		);
	});

	it("reports an interpreter that cannot start", async () => {
		writeFileSync(path.join(root, "not-python"), "");
		h.python = path.join(root, "not-python");
		const error = await service.run({ figmaUrl: "https://www.figma.com/file/x" } as never).catch((e: Error) => e);
		expect((error as Error).message).toMatch(/^Failed to start design-to-code runner: /);
	});
});

describe("a run on a project", () => {
	it("reads the project's design system, and flags the files the review card already has", async () => {
		const project = path.join(root, "project");
		const worktree = path.join(root, "worktree");
		mkdirSync(path.join(worktree, "src"), { recursive: true });
		mkdirSync(project);
		writeFileSync(path.join(worktree, "src", "Header.tsx"), "old");
		h.projects.set("p1", { id: "p1", path: project });
		h.openCard = { worktreePath: worktree };
		backend.script({
			out: [
				`__DESIGN_TO_CODE_RESULT__:${JSON.stringify({
					success: true,
					generated_files: [{ path: "src/Header.tsx" }, { path: "src/Footer.tsx" }, {}],
					visual_tests: [{ path: "../escape.spec.ts" }],
				})}\n`,
			],
		});
		const result = await service.run({
			projectId: "p1",
			figmaUrl: "https://www.figma.com/file/x",
			designSystemPath: " design/tokens.json ",
		} as never);
		expect(result.generated_files?.map((f) => f.exists)).toEqual([true, false, false]);
		expect(result.visual_tests?.map((t) => t.exists)).toEqual([false]);
		const argv = backend.seen().argv;
		expect(argv[argv.indexOf("--project-dir") + 1]).toBe(project);
		expect(argv.slice(argv.indexOf("--design-system-path"), argv.indexOf("--design-system-path") + 2)).toEqual([
			"--design-system-path",
			"design/tokens.json",
		]);

		h.openCard = null;
		backend.script({ out: ['__DESIGN_TO_CODE_RESULT__:{"success": true}\n'] });
		const bare = await service.run({ projectId: "p1", figmaUrl: "x", designSystemPath: path.join(root, "abs.json") } as never);
		expect(bare).toEqual({ success: true, generated_files: [], visual_tests: [] });
		expect(backend.seen().argv).not.toContain("--design-system-path");
	});
});

describe("writing the accepted files", () => {
	it("names the review step in English, and still throws when the card cannot be taken back", async () => {
		const project = path.join(root, "project");
		const worktree = path.join(root, "worktree");
		mkdirSync(project);
		mkdirSync(worktree);
		h.projects.set("p1", { id: "p1", path: project });
		const finish = vi.fn(async () => ({ committed: false }));
		const abandon = vi.fn(async () => {
			throw new Error("worktree busy");
		});
		const openRun = vi.fn(async () => ({ root: worktree, finish, abandon }));

		const outcome = await service.writeFiles("p1", [{ path: "Header.tsx", content: "x" }], openRun as never);
		expect(finish).toHaveBeenCalledWith({
			message: "feat: add Header from an imported design",
			summary: "Component imported from a design: Header",
		});
		expect(outcome.review).toBeNull();

		finish.mockRejectedValueOnce(new Error("commit refused"));
		await expect(service.writeFiles("p1", [{ path: "Header.tsx", content: "y" }], openRun as never)).rejects.toThrow(
			"commit refused",
		);
		expect(abandon).toHaveBeenCalled();
	});
});
