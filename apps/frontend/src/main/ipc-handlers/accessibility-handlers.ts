/**
 * Accessibility Agent IPC Handlers
 *
 * Spawns the Python accessibility runner and forwards events,
 * the structured report, and any errors back to the renderer.
 *
 * Channels:
 *   invoke "accessibility:run"     → { projectPath, targetLevel? }
 *   invoke "accessibility:cancel"  → void
 *   invoke "accessibility:dynamic" → { url?, targetLevel? }: the running app (#391)
 *   invoke "accessibility:app-url" → the App Emulator's URL, or null
 *   invoke "accessibility:fix"     → fixes made on a review card (#391)
 *   invoke "accessibility:export"  → { format, report }: HTML, CSV or PDF
 *
 * Renderer events:
 *   accessibility-event     (progress / start / complete metadata)
 *   accessibility-result    (full A11yReport JSON)
 *   accessibility-error     (string)
 */

import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { requirePythonPath } from "../utils/ensure-python";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import { pythonRunnerEnv } from "../utils/python-runner-env";
import { runDynamicScan } from "../accessibility/dynamic-scan";
import { fixOnReviewCard, readFixRequest } from "../accessibility/fix-run";
import { type ExportFormat, writeExport } from "../accessibility/report-export";
import { appEmulatorService } from "../app-emulator-service";
import { showSaveDialog } from "../electron-utils";
import type { WcagLevel } from "../../shared/types/accessibility";
import {
	cancelServerAnalysis,
	relayServerAnalysis,
	serverProjectAtPath,
} from "./server-analyses";

interface RunRequest {
	projectPath: string;
	targetLevel?: "A" | "AA" | "AAA";
	pageLang?: string;
}

const EVENT_PREFIX = "A11Y_EVENT:";
const RESULT_PREFIX = "A11Y_RESULT:";
const ERROR_PREFIX = "A11Y_ERROR:";

function broadcast(channel: string, payload: unknown): void {
	for (const win of BrowserWindow.getAllWindows()) {
		win.webContents.send(channel, payload);
	}
}

export function registerAccessibilityHandlers(): void {
	let currentProcess: ChildProcess | null = null;

	const killExisting = (): void => {
		cancelServerAnalysis("accessibility");
		if (currentProcess) {
			currentProcess.kill("SIGTERM");
			currentProcess = null;
		}
	};

	ipcMain.handle(
		IPC_CHANNELS.ACCESSIBILITY_RUN,
		async (_event, { projectPath, targetLevel: rawLevel, pageLang }: RunRequest) => {
			killExisting();
			const targetLevel = readLevel(rawLevel);
			const lang = typeof pageLang === "string" && /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(pageLang) ? pageLang : "en";

			if (typeof projectPath !== "string" || !projectPath || projectPath.startsWith("-")) {
				const message = "projectPath is required";
				broadcast(IPC_CHANNELS.ACCESSIBILITY_ERROR, message);
				throw new Error(message);
			}

			// A server project's analysis runs on the server (`server-analyses.ts`).
			const remote = serverProjectAtPath(projectPath);
			if (remote) {
				return relayServerAnalysis(remote, "accessibility", { target_level: targetLevel }, {
					event: IPC_CHANNELS.ACCESSIBILITY_EVENT,
					result: IPC_CHANNELS.ACCESSIBILITY_RESULT,
					error: IPC_CHANNELS.ACCESSIBILITY_ERROR,
				});
			}

			const backendPath = app.isPackaged
				? path.resolve(process.resourcesPath, "backend")
				: path.resolve(app.getAppPath(), "..", "backend");
			const runnerPath = path.resolve(
				backendPath,
				"runners",
				"accessibility_runner.py",
			);

			// Use PythonEnvManager to get the configured Python path
			const pythonExe = await requirePythonPath();

			const child = spawn(
				pythonExe,
				[runnerPath, "--project-path", projectPath, "--target-level", targetLevel, "--page-lang", lang],
				{
					cwd: backendPath,
					env: await pythonRunnerEnv(backendPath),
				} as Parameters<typeof spawn>[2],
			);
			currentProcess = child;

			let buffer = "";
			let result: unknown = null;
			let errorMessage: string | null = null;

			child.stdout?.on("data", (chunk: Buffer) => {
				buffer += chunk.toString();
				let newlineIdx = buffer.indexOf("\n");
				while (newlineIdx >= 0) {
					const line = buffer.slice(0, newlineIdx).trim();
					buffer = buffer.slice(newlineIdx + 1);
					newlineIdx = buffer.indexOf("\n");
					if (!line) continue;

					if (line.startsWith(EVENT_PREFIX)) {
						try {
							const payload = JSON.parse(line.slice(EVENT_PREFIX.length));
							broadcast(IPC_CHANNELS.ACCESSIBILITY_EVENT, payload);
						} catch (err) {
							console.error("[Accessibility] Bad event line:", err);
						}
					} else if (line.startsWith(RESULT_PREFIX)) {
						try {
							result = JSON.parse(line.slice(RESULT_PREFIX.length));
						} catch (err) {
							console.error("[Accessibility] Bad result line:", err);
						}
					} else if (line.startsWith(ERROR_PREFIX)) {
						errorMessage = line.slice(ERROR_PREFIX.length);
					}
				}
			});

			child.stderr?.on("data", (chunk: Buffer) => {
				console.error("[Accessibility] stderr:", chunk.toString());
			});

			return new Promise((resolve, reject) => {
				child.on("close", (code) => {
					if (currentProcess === child) currentProcess = null;
					if (code === 0 && result) {
						broadcast(IPC_CHANNELS.ACCESSIBILITY_RESULT, result);
						resolve(result);
					} else {
						const message =
							errorMessage ?? `accessibility runner exited with code ${code}`;
						broadcast(IPC_CHANNELS.ACCESSIBILITY_ERROR, message);
						reject(new Error(message));
					}
				});

				child.on("error", (err) => {
					if (currentProcess === child) currentProcess = null;
					const message = `Failed to start accessibility runner: ${err.message}`;
					broadcast(IPC_CHANNELS.ACCESSIBILITY_ERROR, message);
					reject(new Error(message));
				});
			});
		},
	);

	ipcMain.handle(IPC_CHANNELS.ACCESSIBILITY_CANCEL, () => {
		killExisting();
		return true;
	});

	ipcMain.handle(IPC_CHANNELS.ACCESSIBILITY_APP_URL, () => appEmulatorService.getUrl());

	ipcMain.handle(
		IPC_CHANNELS.ACCESSIBILITY_DYNAMIC,
		async (_event, request: { url?: unknown; targetLevel?: unknown } | undefined) => {
			const level = readLevel(request?.targetLevel);
			const url = request?.url || appEmulatorService.getUrl();
			return runDynamicScan(url, level);
		},
	);

	ipcMain.handle(IPC_CHANNELS.ACCESSIBILITY_FIX, async (_event, raw: unknown) => {
		const request = readFixRequest(raw);
		if (!request) throw new Error("No fix to make");
		return fixOnReviewCard(request);
	});

	ipcMain.handle(
		IPC_CHANNELS.ACCESSIBILITY_EXPORT,
		async (_event, request: { format?: unknown; report?: unknown; title?: unknown } | undefined) => {
			const format = readFormat(request?.format);
			if (!format) throw new Error("Unknown export format");
			const title =
				typeof request?.title === "string" && request.title.trim()
					? request.title.trim().slice(0, 120)
					: "Accessibility report";
			const { canceled, filePath } = await showSaveDialog({
				defaultPath: `accessibility-report.${format}`,
				filters: [{ name: format.toUpperCase(), extensions: [format] }],
			});
			if (canceled || !filePath) return null;
			await writeExport(format, request?.report, filePath, title);
			return filePath;
		},
	);
}

function readLevel(value: unknown): WcagLevel {
	return value === "A" || value === "AAA" ? value : "AA";
}

function readFormat(value: unknown): ExportFormat | null {
	return value === "html" || value === "csv" || value === "pdf" ? value : null;
}
