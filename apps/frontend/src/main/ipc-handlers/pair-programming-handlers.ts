/**
 * AI Pair Programming IPC Handlers (Feature 10)
 *
 * Manages pair programming sessions: spawns the Python runner, forwards
 * JSON-line events to the renderer, and handles user messages via a
 * temp message-queue file.
 *
 * The AI codes in the worktree of a Kanban card, on its own branch, never in
 * the project folder; when the session ends its work is committed there and
 * the card waits for review (docs/architecture/generated-review.md).
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import type { IPCResult } from "../../shared/types";
import { openReviewRun, type ReviewRun } from "../generated-review/review-run";
import { projectStore } from "../project-store";
import { getConfiguredPythonPath } from "../python-env-manager";
import { readIfExists } from "../utils/existing-file";
import { pythonRunnerEnv } from "../utils/python-runner-env";
import { safeSendToRenderer } from "./utils";


// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PairSession {
	id: string;
	projectId: string;
	goal: string;
	devScope: string;
	aiScope: string;
	status: "planning" | "active" | "paused" | "completed" | "error";
	messages: PairMessage[];
	aiActions: AiAction[];
	createdAt: string;
	updatedAt: string;
}

interface PairMessage {
	id: string;
	role: "user" | "ai";
	content: string;
	timestamp: string;
	isQuestion?: boolean;
}

interface AiAction {
	id: string;
	actionType: string;
	description: string;
	filePath?: string;
	timestamp: string;
	status: "in_progress" | "completed" | "error";
}

interface StartSessionParams {
	projectId: string;
	goal: string;
	devScope: string;
	aiScope: string;
}

// ---------------------------------------------------------------------------
// In-memory session registry
// ---------------------------------------------------------------------------

interface ActiveSession {
	session: PairSession;
	process: ChildProcess | null;
	messagesFile: string;
	streamBuffer: string;
	/** The review card the AI writes to; null once its work is committed. */
	review: ReviewRun | null;
}

const activeSessions = new Map<string, ActiveSession>();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getBackendDir(): string {
	// In packaged app: resources/backend | In dev: apps/backend
	const devPath = path.resolve(
		import.meta.dirname,
		"..",
		"..",
		"..",
		"..",
		"apps",
		"backend",
	);
	const resourcesPath = path.resolve(process.resourcesPath || "", "backend");
	return existsSync(resourcesPath) ? resourcesPath : devPath;
}

function getRunnerPath(): string {
	return path.join(getBackendDir(), "runners", "pair_programming_runner.py");
}

function createMessagesFile(sessionId: string): string {
	// A fresh private folder (0700, random name) rather than a fixed
	// `<tmp>/workpilot-pair/`, where another local user could have planted a
	// link under the session's name before the first write.
	const dir = mkdtempSync(path.join(os.tmpdir(), "workpilot-pair-"));
	const filePath = path.join(dir, `${path.basename(sessionId)}.json`);
	writeFileSync(filePath, JSON.stringify({ pending: [] }), {
		encoding: "utf-8",
		mode: 0o600,
		flag: "wx",
	});
	return filePath;
}

function appendUserMessage(messagesFile: string, content: string): void {
	try {
		const data = JSON.parse(readIfExists(messagesFile) ?? '{"pending":[]}');
		data.pending = data.pending || [];
		data.pending.push({ content, timestamp: new Date().toISOString() });
		writeFileSync(messagesFile, JSON.stringify(data), "utf-8");
	} catch {
		// Ignore write errors silently
	}
}

// ---------------------------------------------------------------------------
// Handler registration
// ---------------------------------------------------------------------------

export function registerPairProgrammingHandlers(
	getMainWindow: () => BrowserWindow | null,
): void {
	// ------------------------------------------------------------------
	// START SESSION
	// ------------------------------------------------------------------
	ipcMain.handle(
		IPC_CHANNELS.PAIR_PROGRAMMING_START,
		async (_, params: StartSessionParams): Promise<IPCResult<PairSession>> => {
			const { projectId, goal, devScope, aiScope } = params;

			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			// Stop any existing session for this project
			const existing = activeSessions.get(projectId);
			if (existing?.process) {
				existing.process.kill("SIGTERM");
				activeSessions.delete(projectId);
			}

			const sessionId = `pair_${Date.now()}`;
			const session: PairSession = {
				id: sessionId,
				projectId,
				goal,
				devScope,
				aiScope,
				status: "planning",
				messages: [],
				aiActions: [],
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			};

			// Spawn the Python runner
			const pythonPath = getConfiguredPythonPath() || "python3";
			const runnerPath = getRunnerPath();

			if (!existsSync(runnerPath)) {
				return { success: false, error: `Runner not found: ${runnerPath}` };
			}

			// The AI's branch: the card's worktree, never the project folder.
			let review: ReviewRun;
			try {
				review = await openReviewRun(
					project.path,
					"pair-programming",
					goalSubject(goal),
					undefined,
					`${goal}\n\nAI: ${aiScope}\nDeveloper: ${devScope}`,
				);
			} catch (error) {
				const details = (error as { details?: string }).details;
				return {
					success: false,
					error: [error instanceof Error ? error.message : String(error), details]
						.filter(Boolean)
						.join(" "),
				};
			}

			const messagesFile = createMessagesFile(sessionId);

			const backendDir = getBackendDir();

			// The user-selected provider and its key, not whatever the main
			// process env holds (utils/python-runner-env.ts).
			const env = await pythonRunnerEnv(backendDir);

			const proc = spawn(
				pythonPath,
				[
					runnerPath,
					"--project-dir",
					review.root,
					"--project-id",
					projectId,
					"--session-id",
					sessionId,
					"--goal",
					goal,
					"--dev-scope",
					devScope,
					"--ai-scope",
					aiScope,
					"--messages-file",
					messagesFile,
				],
				{
					cwd: backendDir,
					env,
				},
			);

			const activeSession: ActiveSession = {
				session,
				process: proc,
				messagesFile,
				streamBuffer: "",
				review,
			};
			activeSessions.set(projectId, activeSession);

			// Handle stdout: JSON lines
			proc.stdout?.on("data", (data: Buffer) => {
				activeSession.streamBuffer += data.toString();
				const lines = activeSession.streamBuffer.split("\n");
				activeSession.streamBuffer = lines.pop() || "";

				for (const line of lines) {
					const trimmed = line.trim();
					if (!trimmed) continue;

					try {
						const event = JSON.parse(trimmed);
						handleRunnerEvent(event, projectId, activeSession, getMainWindow);
					} catch {
						// Non-JSON output (debug logs etc.) — forward as stream
						safeSendToRenderer(
							getMainWindow,
							IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
							projectId,
							{ type: "stream", content: `${trimmed}\n` },
						);
					}
				}
			});

			proc.stderr?.on("data", (data: Buffer) => {
				const msg = data.toString();
				if (msg.trim()) {
					console.error("[PairProgramming] stderr:", msg);
				}
			});

			proc.on("close", (code) => {
				// A session stopped or replaced has already told the window; its
				// late exit must not end the session that took its place.
				if (activeSessions.get(projectId) === activeSession) {
					activeSession.session.status = code === 0 ? "completed" : "error";
					activeSession.session.updatedAt = new Date().toISOString();
					safeSendToRenderer(
						getMainWindow,
						IPC_CHANNELS.PAIR_PROGRAMMING_STATUS,
						projectId,
						code === 0 ? "completed" : "error",
						"",
					);
				}
				// Stopped, finished or failed: what the AI wrote goes to review.
				void settleReview(activeSession, projectId, getMainWindow);
			});

			proc.on("error", (err) => {
				// Never started: the card it was given has nothing on it.
				const unused = activeSession.review;
				activeSession.review = null;
				void unused?.abandon().catch(() => undefined);
				safeSendToRenderer(
					getMainWindow,
					IPC_CHANNELS.PAIR_PROGRAMMING_ERROR,
					projectId,
					err.message,
				);
			});

			return { success: true, data: session };
		},
	);

	// ------------------------------------------------------------------
	// STOP SESSION
	// ------------------------------------------------------------------
	ipcMain.handle(
		IPC_CHANNELS.PAIR_PROGRAMMING_STOP,
		async (_, projectId: string, _sessionId: string): Promise<IPCResult> => {
			const active = activeSessions.get(projectId);
			if (!active) {
				return { success: false, error: "No active session" };
			}
			active.process?.kill("SIGTERM");
			active.session.status = "completed";
			activeSessions.delete(projectId);
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_STATUS,
				projectId,
				"completed",
				"Session stopped by user.",
			);
			return { success: true };
		},
	);

	// ------------------------------------------------------------------
	// SEND MESSAGE (user → AI)
	// ------------------------------------------------------------------
	ipcMain.on(
		IPC_CHANNELS.PAIR_PROGRAMMING_SEND_MESSAGE,
		(_, projectId: string, _sessionId: string, message: string) => {
			const active = activeSessions.get(projectId);
			if (!active) return;

			// Record message in session
			const msg: PairMessage = {
				id: `msg_${Date.now()}`,
				role: "user",
				content: message,
				timestamp: new Date().toISOString(),
			};
			active.session.messages.push(msg);
			active.session.updatedAt = new Date().toISOString();

			// Write to the messages file so the runner picks it up
			appendUserMessage(active.messagesFile, message);
		},
	);

	// ------------------------------------------------------------------
	// GET SESSION
	// ------------------------------------------------------------------
	ipcMain.handle(
		IPC_CHANNELS.PAIR_PROGRAMMING_GET_SESSION,
		async (_, projectId: string): Promise<IPCResult<PairSession | null>> => {
			const active = activeSessions.get(projectId);
			return { success: true, data: active?.session ?? null };
		},
	);
}

/** The card's subject: the start of the goal. */
function goalSubject(goal: string): string {
	const flat = goal.trim().replace(/\s+/g, " ");
	return flat.length > 50 ? `${flat.slice(0, 49)}…` : flat || "session";
}

/**
 * Commit what the AI wrote on its card's branch and put the card in review.
 * A card the session opened and never wrote to goes away. A commit git
 * refuses leaves the work where it is, in the card's worktree: the person
 * watched it being written, and is told where it is.
 */
async function settleReview(
	active: ActiveSession,
	projectId: string,
	getMainWindow: () => BrowserWindow | null,
): Promise<void> {
	const run = active.review;
	if (!run) return;
	active.review = null;
	try {
		const review = await run.finish({
			message: `feat: ${goalSubject(active.session.goal)} (pair programming)`,
			summary: active.session.aiScope,
		});
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.PAIR_PROGRAMMING_REVIEW,
			projectId,
			review.committed ? review : null,
		);
	} catch (error) {
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.PAIR_PROGRAMMING_ERROR,
			projectId,
			`The AI's changes could not be committed on the review branch; they are still in ${run.root}. ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}
}

// ---------------------------------------------------------------------------
// Runner event dispatcher
// ---------------------------------------------------------------------------

function handleRunnerEvent(
	event: Record<string, unknown>,
	projectId: string,
	activeSession: ActiveSession,
	getMainWindow: () => BrowserWindow | null,
): void {
	const { type } = event;

	switch (type) {
		case "status": {
			const status = event.status as string;
			const message = event.message as string;
			if (status === "planning" || status === "active") {
				activeSession.session.status = status;
			}
			activeSession.session.updatedAt = new Date().toISOString();
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_STATUS,
				projectId,
				status,
				message,
			);
			break;
		}

		case "stream": {
			const content = event.content as string;
			// Add AI message to session
			const lastMsg = activeSession.session.messages.at(-1);
			if (lastMsg?.role === "ai") {
				lastMsg.content += content;
			} else {
				activeSession.session.messages.push({
					id: `msg_${Date.now()}`,
					role: "ai",
					content,
					timestamp: new Date().toISOString(),
				});
			}
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
				projectId,
				{ type: "stream", content },
			);
			break;
		}

		case "action": {
			const action: AiAction = {
				id: `action_${Date.now()}`,
				actionType: event.action_type as string,
				description: event.description as string,
				filePath: event.file_path as string | undefined,
				timestamp: (event.timestamp as string) || new Date().toISOString(),
				status: "completed",
			};
			activeSession.session.aiActions.push(action);
			activeSession.session.updatedAt = new Date().toISOString();
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_AI_ACTION,
				projectId,
				action,
			);
			break;
		}

		case "question": {
			const content = event.content as string;
			const qMsg: PairMessage = {
				id: `msg_${Date.now()}`,
				role: "ai",
				content,
				timestamp: new Date().toISOString(),
				isQuestion: true,
			};
			activeSession.session.messages.push(qMsg);
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
				projectId,
				{ type: "question", content },
			);
			break;
		}

		case "conflict": {
			const filePath = event.file_path as string;
			const message = event.message as string;
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_CONFLICT,
				projectId,
				filePath,
				message,
			);
			break;
		}

		case "done": {
			const summary = event.summary as string;
			activeSession.session.status = "completed";
			activeSession.session.updatedAt = new Date().toISOString();
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
				projectId,
				{ type: "done", summary },
			);
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_COMPLETE,
				projectId,
				summary,
			);
			break;
		}

		case "error": {
			const errMsg = event.message as string;
			activeSession.session.status = "error";
			activeSession.session.updatedAt = new Date().toISOString();
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.PAIR_PROGRAMMING_ERROR,
				projectId,
				errMsg,
			);
			break;
		}

		default:
			break;
	}
}
