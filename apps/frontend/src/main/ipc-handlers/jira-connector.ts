/**
 * The Jira connector, called through `apps/backend/runners/jira/connector_call.py`
 * with the backend's Python (the one that has `requests`): the runner is a
 * file of the backend, and every value (operation, parameters) reaches it as
 * an argument, never as part of its source. Its environment holds no
 * credential but the project's own Jira settings.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { getConfiguredPythonPath } from "../python-env-manager";
import { parsePythonCommand } from "../python-detector";
import { getEffectiveSourcePath } from "../updater/path-resolver";
import { envWithoutCredentials } from "../utils/child-env";
import { connectorsRoot } from "../utils/connectors-path";

/** The backend folder, in the repository or in the installed app. */
const backendPath = path.resolve(import.meta.dirname, "..", "..", "..", "backend");

/** What the connector runner can do. */
export type JiraOperation =
	| "test_connection"
	| "list_issues"
	| "get_issue"
	| "get_image_attachments"
	| "list_statuses"
	| "link_pull_request"
	| "move_issue"
	| "search_issues"
	| "get_issues"
	| "project_meta"
	| "add_comment"
	| "delete_comment";

/** A refusal or a failure of the runner, with the code the screen translates. */
export class JiraCallError extends Error {
	constructor(
		message: string,
		readonly code: string,
	) {
		super(message);
	}
}

/** The arguments of one call: the runner, then values only. */
export function jiraCallArgs(operation: JiraOperation, params: Record<string, unknown>): string[] {
	return [
		path.join(backendPath, "runners", "jira", "connector_call.py"),
		connectorsRoot(getEffectiveSourcePath()),
		operation,
		JSON.stringify(params),
	];
}

/** The last line the runner printed, read as its answer. */
function answerOf(stdout: string): { data?: unknown; error?: string; code?: string } | undefined {
	try {
		const text = stdout.trim();
		const answer = JSON.parse(text.slice(text.lastIndexOf("\n") + 1));
		return answer && typeof answer === "object" ? answer : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Runs one operation in `cwd` and gives its data; a refusal or a failure
 * rejects with a `JiraCallError` carrying the runner's code.
 */
export function callJiraConnector(
	cwd: string,
	operation: JiraOperation,
	params: Record<string, unknown> = {},
	envOverrides: Record<string, string> = {},
): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const [command, baseArgs] = parsePythonCommand(getConfiguredPythonPath());
		const proc = spawn(command, [...baseArgs, ...jiraCallArgs(operation, params)], {
			cwd,
			env: envWithoutCredentials(process.env, { PYTHONIOENCODING: "utf-8", ...envOverrides }),
		});
		let stdout = "";
		let stderr = "";
		proc.stdout?.on("data", (data) => {
			stdout += data.toString();
		});
		proc.stderr?.on("data", (data) => {
			stderr += data.toString();
		});
		proc.on("close", (code) => {
			const answer = answerOf(stdout);
			if (answer?.error) {
				reject(new JiraCallError(answer.error, answer.code || "JIRA_API_ERROR"));
			} else if (code === 0 && answer) {
				resolve(answer.data);
			} else {
				const output = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
				reject(new JiraCallError(output || `Process exited with code ${code}`, "JIRA_API_ERROR"));
			}
		});
		proc.on("error", (error) => reject(new JiraCallError(error.message, "JIRA_PYTHON_UNAVAILABLE")));
	});
}
