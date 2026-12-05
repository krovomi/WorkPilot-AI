import {
	existsSync,
	mkdirSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { ipcMain } from "electron";
import {
	AUTO_BUILD_PATHS,
	getSpecsDir,
	IPC_CHANNELS,
} from "../../shared/constants";
import { MODEL_ID_MAP } from "../../shared/constants/models";
import type {
	InsightsModelConfig,
	InsightsSession,
	InsightsSessionSummary,
	IPCResult,
	Task,
	TaskMetadata,
} from "../../shared/types";
import { slugifySpecTitle } from "../../shared/utils/spec-slug";
import {
	askServer,
	clearServerSession,
	deleteServerSession,
	getServerSession,
	listServerSessions,
	newServerSession,
	renameServerSession,
	switchServerSession,
	updateServerModelConfig,
} from "../insights/server-insights";
import { insightsService } from "../insights-service";
import { projectStore } from "../project-store";
import { createServerCard } from "../server-board-actions";
import { featureProject } from "./server-feature-files";
import { getPageFeatureSettings } from "../services/page-llm-config";
import { safeSendToRenderer } from "./utils";

/**
 * Convert full model ID to short model type
 */
function getModelTypeFromModelId(modelId: string): "haiku" | "sonnet" | "opus" {
	for (const [shortName, fullId] of Object.entries(MODEL_ID_MAP)) {
		if (fullId === modelId) {
			return shortName as "haiku" | "sonnet" | "opus";
		}
	}
	// Default fallback to sonnet if model not found
	return "sonnet";
}

/**
 * Read insights feature settings.
 *
 * Le modèle et l'effort viennent de la page Insights si elle les surcharge,
 * sinon des réglages — une seule lecture, dans `services/page-llm-config`.
 */
function getInsightsFeatureSettings(): InsightsModelConfig {
	const { model, thinkingLevel } = getPageFeatureSettings("insights");
	return {
		profileId: "balanced", // Default profile for settings-based config
		model: getModelTypeFromModelId(model),
		thinkingLevel: thinkingLevel as InsightsModelConfig["thinkingLevel"],
	};
}

/**
 * Register all insights-related IPC handlers
 */
export function registerInsightsHandlers(
	getMainWindow: () => BrowserWindow | null,
): void {
	// ============================================
	// Insights Operations
	// ============================================

	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_GET_SESSION,
		async (
			_,
			projectId: string,
		): Promise<IPCResult<InsightsSession | null>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (project.remote) return getServerSession(project);

			const session = insightsService.loadSession(projectId, project.path);
			return { success: true, data: session };
		},
	);

	ipcMain.on(
		IPC_CHANNELS.INSIGHTS_SEND_MESSAGE,
		async (
			_,
			projectId: string,
			message: string,
			modelConfig?: InsightsModelConfig,
		) => {
			const project = featureProject(projectId);
			if (!project) {
				safeSendToRenderer(
					getMainWindow,
					IPC_CHANNELS.INSIGHTS_ERROR,
					projectId,
					"Project not found",
				);
				return;
			}

			// Get feature settings from Agent Settings and merge with provided config
			const featureSettings = getInsightsFeatureSettings();
			const configWithSettings: InsightsModelConfig = {
				// Start with feature settings as defaults
				...featureSettings,
				// Override with any explicitly provided config
				...modelConfig,
			};

			if (project.remote) {
				await askServer(project, message, configWithSettings, {
					chunk: (chunk) =>
						safeSendToRenderer(
							getMainWindow,
							IPC_CHANNELS.INSIGHTS_STREAM_CHUNK,
							projectId,
							chunk,
						),
					status: (status) =>
						safeSendToRenderer(
							getMainWindow,
							IPC_CHANNELS.INSIGHTS_STATUS,
							projectId,
							status,
						),
					error: (error) =>
						safeSendToRenderer(
							getMainWindow,
							IPC_CHANNELS.INSIGHTS_ERROR,
							projectId,
							error,
						),
					sessionUpdated: (session) =>
						safeSendToRenderer(
							getMainWindow,
							IPC_CHANNELS.INSIGHTS_SESSION_UPDATED,
							projectId,
							session,
						),
				});
				return;
			}

			// Await the async sendMessage to ensure proper error handling and
			// that all async operations (like getProcessEnv) complete before
			// the handler returns. This fixes race conditions on Windows where
			// environment setup wouldn't complete before process spawn.
			try {
				await insightsService.sendMessage(
					projectId,
					project.path,
					message,
					configWithSettings,
				);
			} catch (error) {
				// Errors during sendMessage (executor errors) are already emitted via
				// the 'error' event, but we catch here to prevent unhandled rejection
				// and ensure all error types are reported to the UI
				console.error("[Insights IPC] Error in sendMessage:", error);
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				safeSendToRenderer(
					getMainWindow,
					IPC_CHANNELS.INSIGHTS_ERROR,
					projectId,
					`Failed to send message: ${errorMessage}`,
				);
			}
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_CLEAR_SESSION,
		async (_, projectId: string): Promise<IPCResult> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (project.remote) return clearServerSession(project);

			insightsService.clearSession(projectId, project.path);
			return { success: true };
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_CREATE_TASK,
		async (
			_,
			projectId: string,
			title: string,
			description: string,
			metadata?: TaskMetadata,
		): Promise<IPCResult<Task>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (project.remote) {
				// Server mode: a card of the shared board, made by the server.
				return createServerCard(project, title, description, {
					sourceType: "insights",
					...metadata,
				});
			}

			if (!project.autoBuildPath) {
				return {
					success: false,
					error: "WorkPilot AI not initialized for this project",
				};
			}

			try {
				// Generate a unique spec ID based on existing specs
				// Get specs directory path
				const specsBaseDir = getSpecsDir(project.autoBuildPath);
				const specsDir = path.join(project.path, specsBaseDir);

				// Find next available spec number
				let specNumber = 1;
				if (existsSync(specsDir)) {
					const existingDirs = readdirSync(specsDir, { withFileTypes: true })
						.filter((d) => d.isDirectory())
						.map((d) => d.name);

					const existingNumbers = existingDirs
						.map((name) => {
							const regex = /^(\d+)/;
							const match = regex.exec(name);
							return match ? Number.parseInt(match[1], 10) : 0;
						})
						.filter((n) => n > 0);

					if (existingNumbers.length > 0) {
						specNumber = Math.max(...existingNumbers) + 1;
					}
				}

				// Create spec ID with zero-padded number and slugified title
				const slugifiedTitle = slugifySpecTitle(title);
				const specId = `${String(specNumber).padStart(3, "0")}-${slugifiedTitle}`;

				// Create spec directory
				const specDir = path.join(specsDir, specId);
				mkdirSync(specDir, { recursive: true });

				// Build metadata with source type
				const taskMetadata: TaskMetadata = {
					sourceType: "insights",
					...metadata,
				};

				// Create initial implementation_plan.json
				const now = new Date().toISOString();
				const implementationPlan = {
					feature: title,
					description: description,
					created_at: now,
					updated_at: now,
					status: "pending",
					phases: [],
				};

				const planPath = path.join(
					specDir,
					AUTO_BUILD_PATHS.IMPLEMENTATION_PLAN,
				);
				writeFileSync(
					planPath,
					JSON.stringify(implementationPlan, null, 2),
					"utf-8",
				);

				// Save task metadata
				const metadataPath = path.join(specDir, "task_metadata.json");
				writeFileSync(
					metadataPath,
					JSON.stringify(taskMetadata, null, 2),
					"utf-8",
				);

				// Create the task object
				const task: Task = {
					id: specId,
					specId: specId,
					projectId,
					title,
					description,
					status: "backlog",
					subtasks: [],
					logs: [],
					metadata: taskMetadata,
					createdAt: new Date(),
					updatedAt: new Date(),
				};

				// The board reloads its cards next: from disk, not from the
				// list read before this card was written.
				projectStore.invalidateTasksCache(project.id);
				return { success: true, data: task };
			} catch (error) {
				return {
					success: false,
					error:
						error instanceof Error ? error.message : "Failed to create task",
				};
			}
		},
	);

	// List all sessions for a project
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_LIST_SESSIONS,
		async (
			_,
			projectId: string,
		): Promise<IPCResult<InsightsSessionSummary[]>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (project.remote) return listServerSessions(project);

			const sessions = insightsService.listSessions(project.path);
			return { success: true, data: sessions };
		},
	);

	// Create a new session
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_NEW_SESSION,
		async (_, projectId: string): Promise<IPCResult<InsightsSession>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (project.remote) {
				return newServerSession(project, getInsightsFeatureSettings());
			}

			const session = insightsService.createNewSession(projectId, project.path);
			return { success: true, data: session };
		},
	);

	// Switch to a different session
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_SWITCH_SESSION,
		async (
			_,
			projectId: string,
			sessionId: string,
		): Promise<IPCResult<InsightsSession | null>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			if (project.remote) return switchServerSession(project, sessionId);

			const session = insightsService.switchSession(
				projectId,
				project.path,
				sessionId,
			);
			return { success: true, data: session };
		},
	);

	// Delete a session
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_DELETE_SESSION,
		async (_, projectId: string, sessionId: string): Promise<IPCResult> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			if (project.remote) return deleteServerSession(project, sessionId);

			const success = insightsService.deleteSession(
				projectId,
				project.path,
				sessionId,
			);
			if (success) {
				return { success: true };
			}
			return { success: false, error: "Failed to delete session" };
		},
	);

	// Rename a session
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_RENAME_SESSION,
		async (
			_,
			projectId: string,
			sessionId: string,
			newTitle: string,
		): Promise<IPCResult> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			if (project.remote) {
				return renameServerSession(project, sessionId, newTitle);
			}

			const success = insightsService.renameSession(
				project.path,
				sessionId,
				newTitle,
			);
			if (success) {
				return { success: true };
			}
			return { success: false, error: "Failed to rename session" };
		},
	);

	// Update model configuration for a session
	ipcMain.handle(
		IPC_CHANNELS.INSIGHTS_UPDATE_MODEL_CONFIG,
		async (
			_,
			projectId: string,
			sessionId: string,
			modelConfig: InsightsModelConfig,
		): Promise<IPCResult> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			if (project.remote) {
				return updateServerModelConfig(project, sessionId, modelConfig);
			}

			const success = insightsService.updateSessionModelConfig(
				project.path,
				sessionId,
				modelConfig,
			);
			if (success) {
				return { success: true };
			}
			return { success: false, error: "Failed to update model configuration" };
		},
	);

	// ============================================
	// Insights Event Forwarding (Service -> Renderer)
	// ============================================

	// Forward streaming chunks to renderer
	insightsService.on("stream-chunk", (projectId: string, chunk: unknown) => {
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.INSIGHTS_STREAM_CHUNK,
			projectId,
			chunk,
		);
	});

	// Forward status updates to renderer
	insightsService.on("status", (projectId: string, status: unknown) => {
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.INSIGHTS_STATUS,
			projectId,
			status,
		);
	});

	// Forward errors to renderer
	insightsService.on("error", (projectId: string, error: string) => {
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.INSIGHTS_ERROR,
			projectId,
			error,
		);
	});

	// Forward SDK rate limit events to renderer
	insightsService.on("sdk-rate-limit", (rateLimitInfo: unknown) => {
		safeSendToRenderer(
			getMainWindow,
			IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT,
			rateLimitInfo,
		);
	});

	// Forward session-updated events to renderer for real-time UI updates
	insightsService.on(
		"session-updated",
		(projectId: string, session: unknown) => {
			safeSendToRenderer(
				getMainWindow,
				IPC_CHANNELS.INSIGHTS_SESSION_UPDATED,
				projectId,
				session,
			);
		},
	);
}
