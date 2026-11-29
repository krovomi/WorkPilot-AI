/**
 * Agent Coach IPC Handlers
 *
 * Spawns the Python agent coach runner which analyses persisted agent run
 * records under .workpilot/agent-runs/ and generates a coaching report.
 *
 * Channels:
 *   invoke "agentCoach:run"     → { projectPath }
 *   invoke "agentCoach:cancel"  → void
 *
 * Renderer events:
 *   agent-coach-event
 *   agent-coach-result
 *   agent-coach-error
 */

import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { requirePythonPath } from "../utils/ensure-python";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import { pythonRunnerEnv } from "../utils/python-runner-env";
import {
	buildProfile,
	checkTask,
	exportProfile,
	getProfile,
	importProfile,
	readPreferences,
	readProjectPath,
	readSpec,
	setPreferences,
} from "../agent-coach/coach-profile";

interface RunRequest {
	projectPath: string;
}

const EVENT_PREFIX = "AGENT_COACH_EVENT:";
const RESULT_PREFIX = "AGENT_COACH_RESULT:";
const ERROR_PREFIX = "AGENT_COACH_ERROR:";

function broadcast(channel: string, payload: unknown): void {
	for (const win of BrowserWindow.getAllWindows()) {
		win.webContents.send(channel, payload);
	}
}

export function registerAgentCoachHandlers(): void {
	let currentProcess: ChildProcess | null = null;

	const killExisting = (): void => {
		if (currentProcess) {
			currentProcess.kill("SIGTERM");
			currentProcess = null;
		}
	};

	ipcMain.handle(
		IPC_CHANNELS.AGENT_COACH_RUN,
		async (_event, { projectPath }: RunRequest) => {
			killExisting();

			if (!projectPath) {
				const message = "projectPath is required";
				broadcast(IPC_CHANNELS.AGENT_COACH_ERROR, message);
				throw new Error(message);
			}

			const backendPath = app.isPackaged
				? path.resolve(process.resourcesPath, "backend")
				: path.resolve(app.getAppPath(), "..", "backend");
			const runnerPath = path.resolve(
				backendPath,
				"runners",
				"agent_coach_runner.py",
			);

			const pythonExe = await requirePythonPath();

			const child = spawn(
				pythonExe,
				[runnerPath, "--project-path", projectPath],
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
							broadcast(IPC_CHANNELS.AGENT_COACH_EVENT, payload);
						} catch (err) {
							console.error("[AgentCoach] Bad event line:", err);
						}
					} else if (line.startsWith(RESULT_PREFIX)) {
						try {
							result = JSON.parse(line.slice(RESULT_PREFIX.length));
						} catch (err) {
							console.error("[AgentCoach] Bad result line:", err);
						}
					} else if (line.startsWith(ERROR_PREFIX)) {
						errorMessage = line.slice(ERROR_PREFIX.length);
					}
				}
			});

			child.stderr?.on("data", (chunk: Buffer) => {
				console.error("[AgentCoach] stderr:", chunk.toString());
			});

			return new Promise((resolve, reject) => {
				child.on("close", (code) => {
					if (currentProcess === child) currentProcess = null;
					if (code === 0 && result) {
						broadcast(IPC_CHANNELS.AGENT_COACH_RESULT, result);
						resolve(result);
					} else {
						const message =
							errorMessage ?? `agent coach runner exited with code ${code}`;
						broadcast(IPC_CHANNELS.AGENT_COACH_ERROR, message);
						reject(new Error(message));
					}
				});

				child.on("error", (err) => {
					if (currentProcess === child) currentProcess = null;
					const message = `Failed to start agent coach runner: ${err.message}`;
					broadcast(IPC_CHANNELS.AGENT_COACH_ERROR, message);
					reject(new Error(message));
				});
			});
		},
	);

	ipcMain.handle(IPC_CHANNELS.AGENT_COACH_CANCEL, () => {
		killExisting();
		return true;
	});

	registerCoachProfileHandlers();
}

/** The personal style profile (#376): every argument is checked here, then by the runner. */
function registerCoachProfileHandlers(): void {
	const project = (raw: unknown): string => {
		const projectPath = readProjectPath(raw);
		if (!projectPath) throw new Error("projectPath is required");
		return projectPath;
	};
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_GET, (_event, raw: unknown) => getProfile(project(raw)));
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_BUILD, (_event, raw: unknown) => buildProfile(project(raw)));
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_SET, (_event, raw: unknown) => {
		const projectPath = project(raw);
		const preferences = readPreferences((raw as { preferences?: unknown }).preferences);
		if (!preferences) throw new Error("Invalid preferences");
		return setPreferences(projectPath, preferences);
	});
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_EXPORT, (_event, raw: unknown) => exportProfile(project(raw)));
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_IMPORT, (_event, raw: unknown) => importProfile(project(raw)));
	ipcMain.handle(IPC_CHANNELS.COACH_PROFILE_CHECK, (_event, raw: unknown) => {
		const projectPath = project(raw);
		const spec = readSpec(raw);
		if (!spec) throw new Error("Invalid task");
		return checkTask(projectPath, spec);
	});
}
