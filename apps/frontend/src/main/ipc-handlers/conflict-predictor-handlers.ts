/**
 * Conflict Predictor IPC Handlers
 *
 * Handles IPC communication for the Conflict Predictor feature
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, ipcMain } from "electron";
import { projectStore } from "../project-store";
import { parsePythonCommand } from "../python-detector";
import { getConfiguredPythonPath } from "../python-env-manager";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import { pythonRunnerEnv } from "../utils/python-runner-env";


interface ConflictPredictorRequest {
	projectId: string;
}

export function setupConflictPredictorHandlers() {
	let currentProcess: ChildProcess | null = null;

	// Kill existing process when starting a new one
	const killExistingProcess = () => {
		if (currentProcess) {
			currentProcess.kill("SIGTERM");
			currentProcess = null;
		}
	};

	// Resolve backend path once (same logic as agent-process.ts)
	const getBackendPath = (): string => {
		const candidates = [
			...(app.isPackaged ? [join(process.resourcesPath, "backend")] : []),
			join(import.meta.dirname, "..", "..", "..", "backend"),
			join(app.getAppPath(), "..", "backend"),
			join(process.cwd(), "apps", "backend"),
		];
		return candidates.find((p) => existsSync(p)) ?? join(process.cwd(), "apps", "backend");
	};

	// Handle conflict predictor request
	ipcMain.handle(
		IPC_CHANNELS.RUN_CONFLICT_PREDICTION,
		async (event, { projectId }: ConflictPredictorRequest) => {
			const env = await pythonRunnerEnv(getBackendPath());
			return new Promise((resolve, reject) => {
				killExistingProcess();

				const project = projectStore.getProject(projectId);
				if (!project) {
					const errorMessage = `Project not found: ${projectId}`;
					event.sender.send(IPC_CHANNELS.CONFLICT_PREDICTOR_ERROR, errorMessage);
					reject(new Error(errorMessage));
					return;
				}

				const backendPath = getBackendPath();
				const runnerPath = join(
					backendPath,
					"runners",
					"conflict_predictor_runner.py",
				);

				const [pythonCommand, pythonBaseArgs] = parsePythonCommand(
					getConfiguredPythonPath(),
				);
				const spawnedProcess = spawn(
					pythonCommand,
					[...pythonBaseArgs, runnerPath, "--project-path", project.path],
					{
						cwd: backendPath,
						env,
					},
				);

				currentProcess = spawnedProcess;

				// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
				let result: any = null;
				let stdoutError: string | null = null;
				let stderrOutput = "";

				// A line can arrive in several chunks (a large result does): only
				// whole lines are read, the rest waits for the next chunk or the end.
				let pending = "";
				const readLines = (lines: string[]) => {
					for (const line of lines) {
						if (line.startsWith("CONFLICT_PREDICTOR_EVENT:")) {
							try {
								const eventData = JSON.parse(
									line.substring("CONFLICT_PREDICTOR_EVENT:".length),
								);
								event.sender.send(IPC_CHANNELS.CONFLICT_PREDICTOR_EVENT, eventData);
							} catch (e) {
								console.error("Failed to parse conflict predictor event:", e);
							}
						} else if (line.startsWith("CONFLICT_PREDICTOR_RESULT:")) {
							try {
								result = JSON.parse(
									line.substring("CONFLICT_PREDICTOR_RESULT:".length),
								);
							} catch (e) {
								console.error("Failed to parse conflict predictor result:", e);
							}
						} else if (line.startsWith("CONFLICT_PREDICTOR_ERROR:")) {
							stdoutError = line.substring("CONFLICT_PREDICTOR_ERROR:".length);
						}
					}
				};
				spawnedProcess.stdout?.on("data", (data: Buffer) => {
					const lines = (pending + data.toString()).split("\n");
					pending = lines[lines.length - 1];
					readLines(lines.slice(0, -1));
				});

				// Accumulate stderr for error reporting
				spawnedProcess.stderr?.on("data", (data: Buffer) => {
					stderrOutput += data.toString();
					console.error("Conflict Predictor stderr:", data.toString());
				});

				// Handle process completion
				spawnedProcess.on("close", (code: number | null) => {
					if (currentProcess === spawnedProcess) currentProcess = null;
					readLines([pending]);

					if (code === 0 && result) {
						event.sender.send(IPC_CHANNELS.CONFLICT_PREDICTOR_COMPLETE, result);
						resolve(result);
					} else {
						const errorMessage =
							stdoutError ||
							stderrOutput.trim() ||
							`Process exited with code ${code}`;
						event.sender.send(IPC_CHANNELS.CONFLICT_PREDICTOR_ERROR, errorMessage);
						reject(new Error(errorMessage));
					}
				});

				// Handle process error
				spawnedProcess.on("error", (err: Error) => {
					if (currentProcess === spawnedProcess) currentProcess = null;
					const errorMessage = `Failed to start conflict predictor process: ${err.message}`;
					event.sender.send(IPC_CHANNELS.CONFLICT_PREDICTOR_ERROR, errorMessage);
					reject(new Error(errorMessage));
				});
			});
		},
	);

	// Handle process cancellation
	ipcMain.handle(IPC_CHANNELS.CANCEL_CONFLICT_PREDICTION, () => {
		killExistingProcess();
		return true;
	});
}
