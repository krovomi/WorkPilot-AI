/**
 * Bounty Board IPC Handlers
 *
 * Spawns apps/backend/runners/bounty_board_runner.py to run a competitive
 * multi-agent round. The backend is provider-agnostic — callers pass
 * contestants as `provider:model` pairs.
 *
 * Channels:
 *   invoke "bountyBoard:start"        → { projectPath, specId, contestants[], profiles?[], promptOverrides?[] } → { result }
 *   invoke "bountyBoard:listArchives" → { projectPath, specId } → { archives: BountyResult[] }
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { app, ipcMain } from "electron";
import { requirePythonPath } from "../utils/ensure-python";
import { credentialManager } from "../services/credential-manager.js";
import { getRunnerEnv } from "./github/utils/runner-env.js";
import { IPC_CHANNELS } from "../../shared/constants/ipc";

interface ContestantInput {
	provider: string;
	model: string;
	profileId?: string;
	promptOverride?: string;
}

interface StartRequest {
	projectPath: string;
	specId: string;
	contestants: ContestantInput[];
}

interface ListArchivesRequest {
	projectPath: string;
	specId: string;
}

interface StartResponse {
	result: unknown;
}

function resolveBackendPaths(): { backendPath: string; runnerPath: string } {
	const backendPath = app.isPackaged
		? path.resolve(process.resourcesPath, "backend")
		: path.resolve(app.getAppPath(), "..", "backend");
	const runnerPath = path.resolve(
		backendPath,
		"runners",
		"bounty_board_runner.py",
	);
	return { backendPath, runnerPath };
}

/**
 * The spec folder a bounty runs on, or `null` when the project has none by
 * that name.
 *
 * The renderer only offers specs that exist, but this channel is the one place
 * every caller goes through: an id that names no folder (a typo, a spec
 * deleted since the list was drawn, or a path such as `../x`) is refused here
 * instead of becoming a round that burns every contestant's tokens on a spec
 * nobody wrote.
 */
export function findSpecDir(projectPath: string, specId: string): string | null {
	const id = specId.trim();
	if (!id || id === "." || id === ".." || /[\\/]/.test(id)) return null;
	for (const root of [".workpilot", ".autonomousbuild"]) {
		const candidate = path.join(projectPath, root, "specs", id);
		try {
			if (fs.statSync(candidate).isDirectory()) return candidate;
		} catch {
			// absent under this root: try the next one
		}
	}
	return null;
}

/**
 * Credentials for every provider fielded in this round.
 *
 * A bounty is the one run in this application that talks to several providers
 * at once, so it needs all of their keys in one environment — and explicitly
 * *not* a `SELECTED_LLM_PROVIDER`. That variable is how the backend resolves a
 * provider when nobody named one; here every contestant names its own, which
 * `create_agent_client(provider=...)` honours directly. Leaving an ambient one
 * behind would be a second answer to a settled question, and the contestant it
 * happened to name would be the only one whose provider was chosen twice.
 *
 * **The base is `getRunnerEnv`, not a second assembly.** This handler used to
 * build the whole environment out of `credentialManager` alone, and that
 * object never carries Claude's own authentication: the OAuth token comes from
 * `getBestAvailableProfileEnv` and an API profile from `getAPIProfileEnv`,
 * both of which every other runner in the application gets through
 * `getRunnerEnv`. So a Claude contestant was dispatched with no Claude
 * credentials at all and died on "No OAuth token found. WorkPilot AI requires
 * Claude Code OAuth authentication" — on a machine that was authenticated, in
 * the same round where OpenAI and Google reached their providers fine. Two
 * assemblies of one environment is how one of them silently loses a variable.
 *
 * Claude's chain is therefore left to `getRunnerEnv` and never re-stated here:
 * it resolves OAuth mode, API profiles and rate-limit-aware profile swapping
 * together, and re-injecting a key from `credentialManager` on top could
 * contradict the mode it just chose. Only the *other* providers of the board
 * are layered on.
 */
export async function buildContestantEnv(
	contestants: ContestantInput[],
	extraEnv: Record<string, string>,
): Promise<Record<string, string>> {
	const env = await getRunnerEnv(extraEnv);

	const providers = [
		...new Set(
			contestants
				.map((c) => (c.provider || "").trim().toLowerCase())
				.filter(Boolean),
		),
	].filter((provider) => provider !== "claude" && provider !== "anthropic");

	for (const provider of providers) {
		try {
			Object.assign(env, credentialManager.getEnvironmentVariables(provider));
		} catch (err) {
			// One provider's credentials being unreadable must not stop the round:
			// that contestant fails visibly in the board with the provider's own
			// error, which is more useful than refusing to start at all.
			console.warn(
				`[bountyBoard] no credentials for provider "${provider}":`,
				(err as Error).message,
			);
		}
	}
	delete env.SELECTED_LLM_PROVIDER;
	return env;
}

export function registerBountyBoardHandlers(): void {
	ipcMain.handle(
		IPC_CHANNELS.BOUNTY_BOARD_START,
		async (_event, req: StartRequest): Promise<StartResponse> => {
			if (!req.projectPath || !req.specId) {
				throw new Error("projectPath and specId are required");
			}
			if (!findSpecDir(req.projectPath, req.specId)) {
				throw new Error(`Unknown spec "${req.specId}" in this project`);
			}
			if (!Array.isArray(req.contestants) || req.contestants.length === 0) {
				throw new Error("At least one contestant is required");
			}

			const { backendPath, runnerPath } = resolveBackendPaths();
			const pythonExe = await requirePythonPath();

			const contestantsArg = req.contestants
				.map((c) => `${c.provider}:${c.model}`)
				.join(",");
			// Positional lists, one entry per contestant: an override never
			// carries the `||` separator, not even by touching it with a `|` of
			// its own, or every later contestant would get the wrong prompt.
			const profilesArg = req.contestants
				.map((c) => c.profileId || "")
				.join(",");
			const overridesArg = req.contestants
				.map((c) =>
					(c.promptOverride || "")
						.trim()
						.replace(/\|+/g, "|")
						.replace(/^\||\|$/g, ""),
				)
				.join("||");

			const args = [
				runnerPath,
				"--project-path",
				req.projectPath,
				"--spec-id",
				req.specId,
				"--contestants",
				contestantsArg,
			];
			if (req.contestants.some((c) => c.profileId)) {
				args.push("--profiles", profilesArg);
			}
			if (req.contestants.some((c) => c.promptOverride)) {
				args.push("--prompt-overrides", overridesArg);
			}

			// getRunnerEnv already starts from the main env, git variables
			// isolated: spreading process.env again would bring them back.
			const child_env = await buildContestantEnv(req.contestants, {
				PYTHONPATH: backendPath,
			});

			return await new Promise<StartResponse>((resolve, reject) => {
				const child = spawn(pythonExe, args, {
					cwd: backendPath,
					env: child_env,
				} as Parameters<typeof spawn>[2]);

				let stdout = "";
				let stderr = "";
				child.stdout?.on("data", (chunk: Buffer) => {
					stdout += chunk.toString();
				});
				child.stderr?.on("data", (chunk: Buffer) => {
					stderr += chunk.toString();
				});
				child.on("error", (err) => reject(err));
				child.on("close", (code) => {
					const lines = stdout.trim().split("\n").filter(Boolean);
					const lastLine = lines.at(-1) ?? "";
					try {
						const parsed = JSON.parse(lastLine);
						if (parsed.error) {
							reject(new Error(parsed.error));
							return;
						}
						if (code !== 0) {
							reject(
								new Error(
									`bounty_board_runner exited with ${code}: ${stderr}`,
								),
							);
							return;
						}
						resolve({ result: parsed.result });
					} catch (err) {
						reject(
							new Error(
								`Failed to parse runner output: ${(err as Error).message} (stdout=${stdout.slice(0, 200)})`,
							),
						);
					}
				});
			});
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.BOUNTY_BOARD_LIST_ARCHIVES,
		async (
			_event,
			req: ListArchivesRequest,
		): Promise<{ archives: unknown[] }> => {
			if (!req.projectPath || !req.specId) {
				return { archives: [] };
			}
			const specDir = findSpecDir(req.projectPath, req.specId);
			if (!specDir) return { archives: [] };
			const bountyDir = path.join(specDir, "bounty");
			if (!fs.existsSync(bountyDir)) return { archives: [] };

			const files = fs
				.readdirSync(bountyDir)
				.filter((f) => f.endsWith(".json"))
				.sort((a, b) => a.localeCompare(b))
				.reverse();

			const archives: unknown[] = [];
			for (const f of files) {
				try {
					const raw = fs.readFileSync(path.join(bountyDir, f), "utf-8");
					archives.push(JSON.parse(raw));
				} catch {
					// skip malformed
				}
			}
			return { archives };
		},
	);
}
