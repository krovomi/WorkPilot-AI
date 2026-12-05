/**
 * CI/CD Deployment Triggers IPC Handlers (Feature 44)
 *
 * Exposes channels for triggering deployment pipelines after agent PRs:
 *   cicdTriggers:getConfig      — Current trigger configuration per provider
 *   cicdTriggers:setConfig      — Update trigger configuration
 *   cicdTriggers:listRuns       — Recent pipeline run history
 *   cicdTriggers:trigger        — Manually trigger a pipeline for a PR
 *   cicdTriggers:getRunStatus   — Get status of a specific pipeline run
 *   cicdTriggers:cancelRun      — Cancel a running pipeline
 *   cicdTriggers:rollback       — Roll a watched deployment back (#366), and the
 *                                 services linked to it (`cicd-deploy-handlers.ts`)
 *
 * A triggered run is then watched when the settings name a health check or
 * Prometheus (`main/cicd/deploy-watch.ts`, `apps/backend/deploy_watch/`).
 *
 * Supported providers: GitHub Actions, GitLab CI, Azure DevOps Pipelines, Jenkins
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { app, ipcMain } from "electron";
import type { CicdAutoRun, Project } from "../../shared/types";
import {
	getProjectEnvPath,
	readProjectEnv,
	writeProjectEnvFile,
} from "../project-env-file";
import { ensureProjectEnvIgnored } from "../project-initializer";
import { projectStore } from "../project-store";
import { parsePythonCommand } from "../python-detector";
import { getConfiguredPythonPath } from "../python-env-manager";
import { IPC_CHANNELS } from "../../shared/constants/ipc";
import { envWithoutCredentials } from "../utils/child-env";
import { pythonRunnerEnv } from "../utils/python-runner-env";
import {
	SECRET_FOR_NEW_ADDRESS,
	type SecretEndpoint,
	secretKeptForNewAddress,
} from "../utils/masked-secret";
import { parseEnvFile } from "./utils";
import { getAppLanguage } from "../app-language";
import { notificationService } from "../notification-service";
import {
	DEPLOY_WATCH_RUNNER,
	LiveDeployWatches,
	RUN_ID,
	deployAlertText,
	readDeployWatch,
	watchConfigured,
} from "../cicd/deploy-watch";
import {
	isCicdSecret,
	MASKED_TOKEN,
	WATCH_ALERT_KEYS,
	WATCH_FLAG_KEYS,
	WATCH_SOURCE_KEYS,
	watchSettingsView,
} from "../cicd/watch-settings";
import { readReviews } from "../cicd/deploy-figures";
import { readLinkedRollbacks } from "../cicd/linked-rollback";
import { registerCicdDeployHandlers, rollBackLinkedOf } from "./cicd-deploy-handlers";
import {
	CICD_PROVIDERS,
	isProviderRunId,
	runsLimit,
	type TriggerParams,
	triggerParams,
} from "../cicd/trigger-inputs";

export { CICD_PROVIDERS };


function getBackendPath(): string {
	// Bundled resources once packaged, `apps/backend` in dev (app path is
	// `apps/frontend`). Walking up from `import.meta.dirname` (`out/main`)
	// left the repository and the runner was never found.
	return app.isPackaged
		? path.resolve(process.resourcesPath, "backend")
		: path.resolve(app.getAppPath(), "..", "backend");
}

function getRunnerPath(runner = "cicd_triggers_runner.py"): string {
	return path.join(getBackendPath(), "runners", runner);
}

/**
 * The project a renderer-supplied directory names, or null. The renderer is
 * not trusted (rule S6): a directory that is not one of the user's projects
 * is refused before anything is read, written or spawned there.
 */
export function findKnownProject(projectDir: unknown): Project | null {
	if (typeof projectDir !== "string" || projectDir === "") return null;
	const wanted = path.resolve(projectDir);
	return (
		projectStore.getProjects().find((p) => path.resolve(p.path) === wanted) ??
		null
	);
}

const UNKNOWN_PROJECT = { success: false, error: "Project not found" } as const;
const INVALID_TRIGGER = { success: false, error: "Invalid trigger request" } as const;
const INVALID_RUN_ID = { success: false, error: "Invalid run id" } as const;

/** Renderer field → `.workpilot/.env` key. Nothing outside this list is written. */
export const CICD_CONFIG_KEYS: Readonly<Record<string, string>> = {
	provider: "CICD_PROVIDER",
	enabled: "CICD_AUTO_TRIGGER",
	trigger_on_pr: "CICD_TRIGGER_ON_PR",
	trigger_on_merge: "CICD_TRIGGER_ON_MERGE",
	github_token: "CICD_GITHUB_TOKEN",
	github_workflow: "CICD_GITHUB_WORKFLOW",
	github_ref: "CICD_GITHUB_REF",
	gitlab_token: "CICD_GITLAB_TOKEN",
	gitlab_project_id: "CICD_GITLAB_PROJECT_ID",
	gitlab_ref: "CICD_GITLAB_REF",
	azure_token: "CICD_AZURE_TOKEN",
	azure_org: "CICD_AZURE_ORG",
	azure_project: "CICD_AZURE_PROJECT",
	azure_pipeline_id: "CICD_AZURE_PIPELINE_ID",
	jenkins_url: "CICD_JENKINS_URL",
	jenkins_token: "CICD_JENKINS_TOKEN",
	jenkins_job: "CICD_JENKINS_JOB",
	// The watch after a deployment (#366).
	monitor_health_url: "CICD_MONITOR_HEALTH_URL",
	monitor_prometheus_url: "CICD_MONITOR_PROMETHEUS_URL",
	monitor_prometheus_token: "CICD_MONITOR_PROMETHEUS_TOKEN",
	monitor_window_minutes: "CICD_MONITOR_WINDOW_MINUTES",
	monitor_deploy_wait_minutes: "CICD_MONITOR_DEPLOY_WAIT_MINUTES",
	auto_rollback: "CICD_AUTO_ROLLBACK",
	// Other metric sources and the alert channels (#366, lot 3).
	...WATCH_SOURCE_KEYS,
	...WATCH_ALERT_KEYS,
	// The feature flag the rollback turns off first (#366, lot 4).
	...WATCH_FLAG_KEYS,
};

export { MASKED_TOKEN };

/** The CI/CD settings of a project, tokens decrypted — main process only. */
function readCicdConfig(project: Project): Record<string, string> {
	const vars = readProjectEnv(withAutoBuildPath(project));
	return Object.fromEntries(
		Object.entries(vars).filter(([key]) => key.startsWith("CICD_")),
	);
}

/**
 * `.workpilot/.env` keys and values to write for a renderer config, or an
 * error. Unknown fields are ignored; a value spanning lines is refused, since
 * one would add arbitrary variables to the file and to the runner's env.
 */
export function toCicdEnvUpdate(
	config: unknown,
): { ok: true; update: Record<string, string> } | { ok: false; error: string } {
	if (typeof config !== "object" || config === null || Array.isArray(config)) {
		return { ok: false, error: "invalid-config" };
	}
	const update: Record<string, string> = {};
	for (const [field, raw] of Object.entries(config)) {
		const key = CICD_CONFIG_KEYS[field];
		if (!key) continue;
		const value = String(raw ?? "");
		if (/[\r\n\0]/.test(value)) return { ok: false, error: "invalid-value" };
		if ((key.endsWith("_TOKEN") || isCicdSecret(key)) && value === MASKED_TOKEN) continue;
		update[key] = value;
	}
	return { ok: true, update };
}

/** `content` with each key's line replaced, or appended when absent. */
export function applyEnvUpdate(
	content: string,
	update: Record<string, string>,
): string {
	let result = content;
	for (const [key, value] of Object.entries(update)) {
		const line = `${key}=${value}`;
		const existing = new RegExp(`^${key}=.*$`, "m");
		result = existing.test(result)
			? result.replace(existing, () => line)
			: `${result.trimEnd()}\n${line}\n`;
	}
	return result.startsWith("\n") ? result.slice(1) : result;
}

/** The project with its `.workpilot` directory, initialized or not yet. */
function withAutoBuildPath(project: Project): Project {
	return { ...project, autoBuildPath: project.autoBuildPath || ".workpilot" };
}

/** The CI/CD tokens and the address each is sent to (see `SecretEndpoint`). */
export const CICD_SECRET_ENDPOINTS: readonly SecretEndpoint[] = [
	{ secret: "CICD_JENKINS_TOKEN", endpoint: "CICD_JENKINS_URL" }, // pragma: allowlist secret (a key name)
	{ secret: "CICD_MONITOR_PROMETHEUS_TOKEN", endpoint: "CICD_MONITOR_PROMETHEUS_URL" }, // pragma: allowlist secret (a key name)
	{ secret: "CICD_MONITOR_GRAFANA_TOKEN", endpoint: "CICD_MONITOR_GRAFANA_URL" }, // pragma: allowlist secret (a key name)
	{ secret: "CICD_ROLLBACK_FLAG_TOKEN", endpoint: "CICD_ROLLBACK_FLAG_URL" }, // pragma: allowlist secret (a key name)
	{ secret: "CICD_ALERT_SMTP_PASSWORD", endpoint: "CICD_ALERT_SMTP_HOST" }, // pragma: allowlist secret (a key name)
];

/** Writes the update, or answers why not: a kept token never moves to a new address. */
async function writeCicdConfig(
	project: Project,
	update: Record<string, string>,
): Promise<string | null> {
	const located = withAutoBuildPath(project);
	const envPath = getProjectEnvPath(located) as string;
	let current = "";
	try {
		// As stored: `enc:` values stay as they are, encoding is idempotent.
		current = fs.readFileSync(envPath, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const next = applyEnvUpdate(current, update);
	if (secretKeptForNewAddress(CICD_SECRET_ENDPOINTS, parseEnvFile(current), parseEnvFile(next))) {
		return SECRET_FOR_NEW_ADDRESS;
	}
	writeProjectEnvFile(envPath, next);
	await ensureProjectEnvIgnored(project.path, located.autoBuildPath as string);
	return null;
}

async function runRunner(
	project: Project,
	args: string[],
	runner?: string,
	runnerEnv?: Record<string, string>,
): Promise<{ success: boolean; data?: unknown; error?: string }> {
	const pythonPath = getConfiguredPythonPath();
	const [cmd, pythonBaseArgs] = parsePythonCommand(pythonPath);
	const cmdArgs = [...pythonBaseArgs, getRunnerPath(runner), ...args];

	return new Promise((resolve) => {
		// Only the CI/CD settings, decrypted: the project's files are never
		// spread whole into the child's environment.
		const env = runnerEnv ?? envWithoutCredentials(process.env, readCicdConfig(project));

		const proc = spawn(cmd, cmdArgs, { env, cwd: project.path });
		const stdout: string[] = [];
		const stderr: string[] = [];
		proc.stdout?.on("data", (d: Buffer) => stdout.push(d.toString()));
		proc.stderr?.on("data", (d: Buffer) => stderr.push(d.toString()));

		proc.on("close", (code) => {
			const out = stdout.join("").trim();
			if (code === 0) {
				try {
					resolve({ success: true, data: JSON.parse(out) });
				} catch {
					resolve({ success: true, data: { message: out } });
				}
			} else {
				resolve({ success: false, error: stderr.join("").trim() || out });
			}
		});
		proc.on("error", (err) => resolve({ success: false, error: err.message }));
	});
}

function getRunsLogPath(projectDir: string): string {
	return path.join(projectDir, ".workpilot", "cicd_runs.json");
}

function loadRuns(projectDir: string): object[] {
	const logPath = getRunsLogPath(projectDir);
	if (!fs.existsSync(logPath)) return [];
	try {
		// A log that is not a list is no log: a trigger must still record its run.
		const runs: unknown = JSON.parse(fs.readFileSync(logPath, "utf-8"));
		return Array.isArray(runs) ? runs : [];
	} catch {
		return [];
	}
}

function saveRun(projectDir: string, run: object): void {
	const runs = loadRuns(projectDir);
	runs.unshift(run);
	// Keep last 200 runs
	const trimmed = runs.slice(0, 200);
	fs.mkdirSync(path.dirname(getRunsLogPath(projectDir)), { recursive: true });
	fs.writeFileSync(
		getRunsLogPath(projectDir),
		JSON.stringify(trimmed, null, 2),
		"utf-8",
	);
}

/** Where a run came from, and the task an automatic one was started for. */
interface RunOrigin {
	source?: "manual" | "auto";
	event?: "pr" | "merge";
	task_id?: string;
	spec_id?: string;
}

type RunnerResult = Awaited<ReturnType<typeof runRunner>>;

const liveWatches = new LiveDeployWatches();

/** A linked project's rollback: its own CI/CD settings, never the root's. */
const linkedRunner = (linked: Project, args: string[]) => runRunner(linked, args, DEPLOY_WATCH_RUNNER);

/** Starts the watch of a triggered run when the settings name something to watch. */
function startDeployWatch(project: Project, runId: string): void {
	let config: Record<string, string>;
	try {
		config = readCicdConfig(project);
	} catch {
		return;
	}
	if (!watchConfigured(config)) return;
	liveWatches.start(project.path, runId, async () => {
		// The environment of a Python runner (the user's provider and its key,
		// for the incident report) plus the CI/CD settings: no more than any
		// view runner gets (docs/rules/security.md, S4).
		const env = await pythonRunnerEnv(getBackendPath(), { extra: config });
		// The project's name and the app's language, for the alerts sent to
		// Slack, PagerDuty and e-mail; argv, never a shell.
		const language = getAppLanguage() === "fr" ? "fr" : "en";
		await runRunner(
			project,
			[
				"--action",
				"watch",
				"--project",
				project.path,
				"--run-id",
				runId,
				"--project-name",
				project.name.slice(0, 100),
				"--language",
				language,
			],
			DEPLOY_WATCH_RUNNER,
			env,
		);
		// The rollback started: the services linked to this one go back too.
		await rollBackLinkedOf(project, runId, linkedRunner);
		// A warning or critical verdict reaches the person on the app's
		// notification channels (desktop, ntfy, Telegram).
		const alert = deployAlertText(getAppLanguage(), project.name, readDeployWatch(project.path, runId, true));
		if (alert) notificationService.announce(project.id, alert);
	});
}

/**
 * Triggers the configured pipeline and records the run in
 * `.workpilot/cicd_runs.json`: pending first, then triggered or failed.
 */
async function triggerPipeline(
	project: Project,
	params: TriggerParams,
	origin: RunOrigin = {},
): Promise<{ id: string; triggeredAt: string; result: RunnerResult }> {
	const run = {
		id: Date.now().toString(),
		triggered_at: new Date().toISOString(),
		status: "pending",
		provider: params.provider,
		pr_url: params.pr_url ?? "",
		branch: params.branch ?? "",
		source: origin.source ?? "manual",
		...(origin.event ? { event: origin.event } : {}),
		...(origin.task_id ? { task_id: origin.task_id } : {}),
		...(origin.spec_id ? { spec_id: origin.spec_id } : {}),
	};
	saveRun(project.path, run);

	const result = await runRunner(project, [
		"--action",
		"trigger",
		"--provider",
		params.provider,
		"--project",
		project.path,
		...(params.pr_url ? ["--pr-url", params.pr_url] : []),
		...(params.branch ? ["--branch", params.branch] : []),
		...(params.workflow ? ["--workflow", params.workflow] : []),
		"--output-json",
	]);

	// Update run status
	const runs = loadRuns(project.path);
	const idx = runs.findIndex((r: unknown) => (r as { id: string }).id === run.id);
	if (idx >= 0) {
		(runs[idx] as Record<string, unknown>).status = result.success ? "triggered" : "failed";
		(runs[idx] as Record<string, unknown>).error = result.success ? undefined : result.error;
		(runs[idx] as Record<string, unknown>).run_data = result.data;
		fs.writeFileSync(getRunsLogPath(project.path), JSON.stringify(runs, null, 2), "utf-8");
	}
	if (result.success) startDeployWatch(project, run.id);
	return { id: run.id, triggeredAt: run.triggered_at, result };
}

/**
 * Whether the CI/CD settings of `project` ask for a pipeline on `event` (an
 * agent opened a task's pull request, or that pull request was merged): the
 * provider they name, or null.
 *
 * `CICD_AUTO_TRIGGER` turns it on; `CICD_TRIGGER_ON_PR` and
 * `CICD_TRIGGER_ON_MERGE` (each on unless "false") pick the events. A provider
 * outside the four the runner knows is no provider.
 */
export function autoTriggerProvider(
	config: Record<string, string>,
	event: "pr" | "merge",
): string | null {
	if (config.CICD_AUTO_TRIGGER !== "true") return null;
	const flag = event === "pr" ? config.CICD_TRIGGER_ON_PR : config.CICD_TRIGGER_ON_MERGE;
	if (flag === "false") return null;
	const provider = (config.CICD_PROVIDER ?? "").trim();
	return (CICD_PROVIDERS as readonly string[]).includes(provider) ? provider : null;
}

/**
 * After an agent opened a task's pull request (`event: "pr"`, on the PR's
 * branch) or after that pull request was merged (`"merge"`, on the branch it
 * went into): triggers the configured pipeline when the project's CI/CD
 * settings ask for it, and answers what the task should show. `null` when
 * nothing is configured. Never throws: a pipeline that cannot start must not
 * undo the pull request or the merge.
 */
export async function autoTriggerForTask(
	project: Project,
	event: "pr" | "merge",
	pr: { prUrl: string; branch?: string; taskId: string; specId: string },
): Promise<CicdAutoRun | null> {
	let provider: string | null;
	try {
		provider = autoTriggerProvider(readCicdConfig(project), event);
	} catch {
		return null;
	}
	if (!provider) return null;
	try {
		const { id, triggeredAt, result } = await triggerPipeline(
			project,
			{ provider, pr_url: pr.prUrl, branch: pr.branch },
			{ source: "auto", event, task_id: pr.taskId, spec_id: pr.specId },
		);
		const data = (result.data ?? {}) as Record<string, unknown>;
		const error =
			typeof data.error === "string" ? data.error : result.success ? undefined : result.error;
		const webUrl = typeof data.web_url === "string" ? data.web_url : undefined;
		return {
			id,
			provider,
			event,
			status: error ? "failed" : "triggered",
			triggeredAt,
			...(error ? { error: error.slice(0, 500) } : {}),
			...(webUrl && /^https:\/\//.test(webUrl) ? { webUrl } : {}),
		};
	} catch (err) {
		return {
			id: Date.now().toString(),
			provider,
			event,
			status: "failed",
			triggeredAt: new Date().toISOString(),
			error: String(err).slice(0, 500),
		};
	}
}

/**
 * A run of the log with its deployment watch, when it has one: what its
 * rollback took back with it, and what the person said of its verdict.
 */
function withWatch(projectPath: string, run: object, reviews: Record<string, string>): object {
	const id = (run as { id?: unknown }).id;
	if (typeof id !== "string") return run;
	const watch = readDeployWatch(projectPath, id, liveWatches.isLive(projectPath, id));
	if (!watch) return run;
	const linked = readLinkedRollbacks(projectPath, id);
	const review = reviews[id];
	return { ...run, watch: { ...watch, ...(linked ? { linked } : {}), ...(review ? { review } : {}) } };
}

export function registerCICDTriggersHandlers(): void {
	registerCicdDeployHandlers(findKnownProject);

	ipcMain.handle(IPC_CHANNELS.CICD_TRIGGERS_GET_CONFIG, (_event, projectDir: unknown) => {
		const project = findKnownProject(projectDir);
		if (!project) return UNKNOWN_PROJECT;
		try {
			const cfg = readCicdConfig(project);
			return {
				success: true,
				data: {
					provider: cfg.CICD_PROVIDER ?? "",
					enabled: cfg.CICD_AUTO_TRIGGER === "true",
					trigger_on_pr: cfg.CICD_TRIGGER_ON_PR !== "false",
					trigger_on_merge: cfg.CICD_TRIGGER_ON_MERGE !== "false",
					// GitHub Actions
					github_token: cfg.CICD_GITHUB_TOKEN ? "***" : "",
					github_workflow: cfg.CICD_GITHUB_WORKFLOW ?? "",
					github_ref: cfg.CICD_GITHUB_REF ?? "main",
					// GitLab CI
					gitlab_token: cfg.CICD_GITLAB_TOKEN ? "***" : "",
					gitlab_project_id: cfg.CICD_GITLAB_PROJECT_ID ?? "",
					gitlab_ref: cfg.CICD_GITLAB_REF ?? "main",
					// Azure DevOps
					azure_token: cfg.CICD_AZURE_TOKEN ? "***" : "",
					azure_org: cfg.CICD_AZURE_ORG ?? "",
					azure_project: cfg.CICD_AZURE_PROJECT ?? "",
					azure_pipeline_id: cfg.CICD_AZURE_PIPELINE_ID ?? "",
					// Jenkins
					jenkins_url: cfg.CICD_JENKINS_URL ?? "",
					jenkins_token: cfg.CICD_JENKINS_TOKEN ? "***" : "",
					jenkins_job: cfg.CICD_JENKINS_JOB ?? "",
					// Watch after a deployment
					monitor_health_url: cfg.CICD_MONITOR_HEALTH_URL ?? "",
					monitor_prometheus_url: cfg.CICD_MONITOR_PROMETHEUS_URL ?? "",
					monitor_prometheus_token: cfg.CICD_MONITOR_PROMETHEUS_TOKEN ? "***" : "",
					monitor_window_minutes: cfg.CICD_MONITOR_WINDOW_MINUTES ?? "",
					monitor_deploy_wait_minutes: cfg.CICD_MONITOR_DEPLOY_WAIT_MINUTES ?? "",
					auto_rollback: cfg.CICD_AUTO_ROLLBACK === "true",
					...watchSettingsView(cfg),
				},
			};
		} catch (err) {
			return { success: false, error: String(err) };
		}
	});

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_SET_CONFIG,
		async (_event, projectDir: unknown, config: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			const parsed = toCicdEnvUpdate(config);
			if (!parsed.ok) return { success: false, error: parsed.error };
			try {
				// Encrypted in .workpilot/.env (0600 + banner without a keyring).
				const refusal = await writeCicdConfig(project, parsed.update);
				return refusal ? { success: false, error: refusal } : { success: true };
			} catch (err) {
				return { success: false, error: String(err) };
			}
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_LIST_RUNS,
		(_event, projectDir: unknown, limit?: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			try {
				const reviews = readReviews(project.path);
				const runs = loadRuns(project.path)
					.slice(0, runsLimit(limit))
					.map((run) => withWatch(project.path, run, reviews));
				return { success: true, data: runs };
			} catch (err) {
				return { success: false, error: String(err) };
			}
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_TRIGGER,
		async (_event, projectDir: unknown, raw: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			const params = triggerParams(raw);
			if (!params) return INVALID_TRIGGER;
			const { result } = await triggerPipeline(project, params);
			return result;
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_GET_RUN_STATUS,
		async (_event, projectDir: unknown, runId: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			if (!isProviderRunId(runId)) return INVALID_RUN_ID;
			return runRunner(project, [
				"--action",
				"status",
				"--run-id",
				runId,
				"--project",
				project.path,
				"--output-json",
			]);
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_CANCEL_RUN,
		async (_event, projectDir: unknown, runId: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			if (!isProviderRunId(runId)) return INVALID_RUN_ID;
			return runRunner(project, [
				"--action",
				"cancel",
				"--run-id",
				runId,
				"--project",
				project.path,
				"--output-json",
			]);
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.CICD_TRIGGERS_ROLLBACK,
		async (_event, projectDir: unknown, runId: unknown) => {
			const project = findKnownProject(projectDir);
			if (!project) return UNKNOWN_PROJECT;
			if (typeof runId !== "string" || !RUN_ID.test(runId)) return INVALID_RUN_ID;
			if (liveWatches.isLive(project.path, runId)) {
				return { success: false, error: "watch-running" };
			}
			const result = await runRunner(
				project,
				["--action", "rollback", "--project", project.path, "--run-id", runId],
				DEPLOY_WATCH_RUNNER,
			);
			if (!result.success) return { success: false, error: result.error };
			await rollBackLinkedOf(project, runId, linkedRunner);
			return { success: true, data: readDeployWatch(project.path, runId, false) };
		},
	);
}
