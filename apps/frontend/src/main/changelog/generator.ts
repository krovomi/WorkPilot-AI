import { EventEmitter } from "node:events";
import type {
	ChangelogGenerationProgress,
	ChangelogGenerationRequest,
	ChangelogGenerationResult,
	TaskSpecContent,
} from "../../shared/types";
import { runOneShotLLM } from "../oneshot-llm";
import { buildChangelogPrompt, buildGitPrompt } from "./formatter";
import { getBranchDiffCommits, getCommits } from "./git-integration";
import { extractChangelog } from "./parser";

/** How long one changelog may take to write. */
const GENERATION_TIMEOUT_MS = 300_000;

/**
 * Core changelog generation logic: the prompt from the chosen cards or
 * commits, then one completion by the active provider.
 */
export class ChangelogGenerator extends EventEmitter {
	/** The generation running for each project, to stop it. */
	private generations = new Map<string, AbortController>();
	private debugEnabled: boolean;

	constructor(
		private pythonPath: string,
		private autoBuildSourcePath: string,
		debugEnabled: boolean,
		/** The model call; tests stand in for it. */
		private complete: typeof runOneShotLLM = runOneShotLLM,
	) {
		super();
		this.debugEnabled = debugEnabled;
	}

	private debug(...args: unknown[]): void {
		if (this.debugEnabled) {
			console.warn("[ChangelogGenerator]", ...args);
		}
	}

	/**
	 * Generate a changelog with the active provider
	 * Supports multiple source modes: tasks (specs), git-history, or branch-diff
	 */
	async generate(
		projectId: string,
		projectPath: string,
		request: ChangelogGenerationRequest,
		specs?: TaskSpecContent[],
	): Promise<void> {
		const sourceMode = request.sourceMode || "tasks";

		this.debug("generate called", {
			projectId,
			projectPath,
			sourceMode,
			taskCount: request.taskIds?.length || 0,
			version: request.version,
			format: request.format,
			audience: request.audience,
		});

		// Stop the generation already running for this project
		this.cancel(projectId);

		let prompt: string;
		let itemCount: number;

		// Handle different source modes
		if (sourceMode === "git-history" && request.gitHistory) {
			// Git history mode
			this.emitProgress(projectId, {
				stage: "loading_commits",
				progress: 10,
				message: "Loading commits from git history...",
			});

			const commits = getCommits(
				projectPath,
				request.gitHistory,
				this.debugEnabled,
			);
			if (commits.length === 0) {
				this.emitError(projectId, "No commits found for the specified range");
				return;
			}

			prompt = buildGitPrompt(request, commits);
			itemCount = commits.length;
		} else if (sourceMode === "branch-diff" && request.branchDiff) {
			// Branch diff mode
			this.emitProgress(projectId, {
				stage: "loading_commits",
				progress: 10,
				message: `Loading commits between ${request.branchDiff.baseBranch} and ${request.branchDiff.compareBranch}...`,
			});

			const commits = getBranchDiffCommits(
				projectPath,
				request.branchDiff,
				this.debugEnabled,
			);
			if (commits.length === 0) {
				this.emitError(
					projectId,
					"No commits found between the specified branches",
				);
				return;
			}

			prompt = buildGitPrompt(request, commits);
			itemCount = commits.length;
		} else {
			// Tasks mode (original behavior)
			if (!specs || specs.length === 0) {
				this.emitError(projectId, "No specs provided for changelog generation");
				return;
			}

			this.emitProgress(projectId, {
				stage: "loading_specs",
				progress: 10,
				message: "Preparing changelog generation...",
			});

			prompt = buildChangelogPrompt(request, specs);
			itemCount = specs.length;
		}

		this.debug("Prompt built", {
			promptLength: prompt.length,
			promptPreview: `${prompt.substring(0, 500)}...`,
		});

		this.emitProgress(projectId, {
			stage: "generating",
			progress: 30,
			message: "Generating changelog...",
		});

		// One text completion by the provider the person chose, as every view
		// asks it (`oneshot_completion_runner.py`): never a CLI of its own.
		const controller = new AbortController();
		this.generations.set(projectId, controller);
		let failure: string | null = null;
		const answer = await this.complete({
			prompt,
			projectDir: projectPath,
			autoBuildSourcePath: this.autoBuildSourcePath,
			pythonPath: this.pythonPath,
			timeoutMs: GENERATION_TIMEOUT_MS,
			signal: controller.signal,
			rateLimitSource: "changelog",
			onRateLimit: (info) => this.emit("rate-limit", projectId, { ...info, projectId }),
			onFailure: (reason) => {
				failure = reason;
			},
			debugLabel: "ChangelogGenerator",
		});
		// Stopped, or replaced by a newer generation: this one says nothing more.
		if (this.generations.get(projectId) !== controller) return;
		this.generations.delete(projectId);

		const changelog = answer?.trim() ? extractChangelog(answer.trim()) : "";
		if (!changelog) {
			this.emitError(projectId, failure ?? "The model returned no changelog");
			return;
		}
		this.emitProgress(projectId, {
			stage: "complete",
			progress: 100,
			message: "Changelog generation complete",
		});
		const result: ChangelogGenerationResult = {
			success: true,
			changelog,
			version: request.version,
			tasksIncluded: itemCount,
		};
		this.emit("generation-complete", projectId, result);
	}

	/**
	 * Cancel ongoing generation
	 */
	cancel(projectId: string): boolean {
		const controller = this.generations.get(projectId);
		if (!controller) return false;
		this.generations.delete(projectId);
		controller.abort();
		return true;
	}

	/**
	 * Emit progress update
	 */
	private emitProgress(
		projectId: string,
		progress: ChangelogGenerationProgress,
	): void {
		this.emit("generation-progress", projectId, progress);
	}

	/**
	 * Emit error
	 */
	private emitError(projectId: string, error: string): void {
		this.emit("generation-progress", projectId, {
			stage: "error",
			progress: 0,
			message: error,
			error,
		});
		this.emit("generation-error", projectId, error);
	}
}
