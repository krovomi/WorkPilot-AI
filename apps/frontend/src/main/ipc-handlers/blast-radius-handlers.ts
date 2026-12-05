/**
 * Blast Radius IPC Handlers
 *
 * Channel: blastRadius:analyze
 *   → { projectRoot, targets: string[] } → BlastRadiusReport
 *
 * Provider-agnostic: calls the deterministic Python analyser (no LLM).
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { app, ipcMain } from "electron";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import { resolveInProject, resolveWritableUnder } from "../security/renderer-path";
import { requirePythonPath } from "../utils/ensure-python";
import { pythonStaticRunnerEnv } from "../utils/python-runner-env";

/** More targets than anyone types in the view. */
export const MAX_TARGETS = 200;

/**
 * The renderer's targets as paths relative to `root`: each one, relative to
 * the root or absolute, kept only when it stays inside the root (links
 * resolved for the part that exists). A comma would split a target in two
 * on the runner's command line, so such a target is not kept either.
 */
export function confineTargets(
	root: string,
	givenRoot: string,
	targets: readonly string[],
): string[] {
	const kept: string[] = [];
	for (const target of targets) {
		const trimmed = target.trim();
		if (!trimmed || trimmed.includes(",")) continue;
		const relative = path.isAbsolute(trimmed)
			? path.relative(givenRoot, trimmed)
			: trimmed;
		const resolved = resolveWritableUnder(root, relative);
		if (resolved) kept.push(path.relative(root, resolved));
	}
	return [...new Set(kept)];
}

function isTargetList(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length <= MAX_TARGETS &&
		value.every((entry) => typeof entry === "string")
	);
}

async function runAnalysis(
	projectRoot: unknown,
	targets: unknown,
): Promise<unknown> {
	// The renderer names a folder of an open project (or one picked in a
	// dialog) and targets inside it; nothing else is read (security.md, S6).
	const root = resolveInProject(projectRoot, "directory");
	if (!root) {
		throw new Error("The project root is not in an open project.");
	}
	if (!isTargetList(targets)) {
		throw new Error(`Give at most ${MAX_TARGETS} target paths.`);
	}
	const relativeTargets = confineTargets(
		root,
		path.resolve(String(projectRoot)),
		targets,
	);

	const backendPath = app.isPackaged
		? path.resolve(process.resourcesPath, "backend")
		: path.resolve(app.getAppPath(), "..", "backend");
	const runnerPath = path.resolve(
		backendPath,
		"runners",
		"blast_radius_runner.py",
	);
	const pythonExe = await requirePythonPath();

	const args = [
		runnerPath,
		"--project-root",
		root,
		"--targets",
		relativeTargets.join(","),
	];

	return new Promise((resolve, reject) => {
		// A static analysis: no model, so no credential in its environment.
		const env = pythonStaticRunnerEnv(backendPath);

		const child = spawn(pythonExe, args, {
			cwd: backendPath,
			env,
		} as Parameters<typeof spawn>[2]);

		let stdout = "";
		let stderr = "";
		child.stdout?.on("data", (c: Buffer) => {
			stdout += c.toString();
		});
		child.stderr?.on("data", (c: Buffer) => {
			stderr += c.toString();
		});
		child.on("error", reject);
		child.on("close", (code) => {
			const lines = stdout.trim().split("\n").filter(Boolean);
			if (lines.length === 0) {
				reject(
					new Error(
						`blast-radius runner produced no output. Exit code: ${code}. Stderr: ${stderr || "(empty)"}`,
					),
				);
				return;
			}
			const last = lines.pop() ?? "";
			try {
				const parsed = JSON.parse(last) as Record<string, unknown>;
				if (parsed.error) {
					const errorMessage =
						typeof parsed.error === "string"
							? parsed.error
							: JSON.stringify(parsed.error);
					reject(new Error(errorMessage));
					return;
				}
				if (code !== 0) {
					reject(new Error(`runner exit ${code}: ${stderr}`));
					return;
				}
				resolve(parsed);
			} catch (err) {
				reject(
					new Error(
						`Failed to parse blast-radius runner output: ${(err as Error).message}. Last line: ${last}`,
					),
				);
			}
		});
	});
}

export function registerBlastRadiusHandlers(): void {
	ipcMain.handle(
		IPC_CHANNELS.BLAST_RADIUS_ANALYZE,
		async (_e, request: unknown) => {
			const { projectRoot, targets } =
				request && typeof request === "object"
					? (request as { projectRoot?: unknown; targets?: unknown })
					: {};
			return runAnalysis(projectRoot, targets);
		},
	);
}
