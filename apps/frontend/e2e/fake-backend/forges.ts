/**
 * A GitHub and a GitLab for the desktop specs: the proxy of
 * `tests/server_e2e/fake_forge.py` (two issues, one pull or merge request),
 * started alone by `tests/server_e2e/forge_only.py`.
 *
 * The app's main process calls the real hosts; `env()` sends its requests
 * through the proxy (Node's own `fetch` follows `HTTPS_PROXY` once
 * `NODE_USE_ENV_PROXY` is set) and trusts the run's authority
 * (`NODE_EXTRA_CA_CERTS`). The loopback stays direct: the local backend and
 * the fake model are on it.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { withoutCredentials } from "../app-harness";

const REPO = path.resolve(import.meta.dirname, "..", "..", "..", "..");

export interface ForgeCall {
	method: string;
	host: string;
	path: string;
	query: string;
	/** A SHA-256 prefix of the token the call carried (`token_tag`), "" without one. */
	token: string;
	body?: unknown;
}

export interface FakeForges {
	githubRepo: string;
	gitlabHost: string;
	gitlabProject: string;
	/** The app's environment for the forges. */
	env: () => Record<string, string>;
	/** What the forges were asked so far, oldest first. */
	calls: () => Promise<ForgeCall[]>;
	close: () => Promise<void>;
}

export async function startFakeForges(): Promise<FakeForges> {
	const python =
		process.env.WORKPILOT_E2E_PYTHON || path.join(REPO, "apps", "backend", ".venv", "bin", "python");
	if (!existsSync(python)) throw new Error(`the backend's Python is missing: ${python}`);
	const child = spawn(python, ["-m", "tests.server_e2e.forge_only"], {
		cwd: REPO,
		env: withoutCredentials(process.env),
		stdio: ["pipe", "pipe", "inherit"],
	});
	const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
	const line = await new Promise<string>((resolve, reject) => {
		createInterface({ input: child.stdout }).once("line", resolve);
		void exited.then((code) => reject(new Error(`the fake forges exited (${code})`)));
	});
	const started = JSON.parse(line) as {
		url: string;
		caFile: string;
		githubRepo: string;
		gitlabHost: string;
		gitlabProject: string;
	};
	return {
		githubRepo: started.githubRepo,
		gitlabHost: started.gitlabHost,
		gitlabProject: started.gitlabProject,
		env: () => ({
			NODE_USE_ENV_PROXY: "1",
			HTTPS_PROXY: started.url,
			https_proxy: started.url,
			NO_PROXY: "127.0.0.1,localhost",
			no_proxy: "127.0.0.1,localhost",
			NODE_EXTRA_CA_CERTS: started.caFile,
		}),
		calls: async () => (await (await fetch(`${started.url}/calls`)).json()) as ForgeCall[],
		close: async () => {
			child.stdin.end();
			await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
			if (child.exitCode === null) child.kill();
		},
	};
}
