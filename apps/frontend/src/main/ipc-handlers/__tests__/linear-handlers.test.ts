/**
 * The Linear IPC handlers: connection check, teams, projects, issues and the
 * import of issues as tasks.
 *
 * Replaced seams: Linear itself (`fetch`, answering from a list of canned
 * responses and recording each request), the project store, the project's
 * `.env` (its own tests: project-env-file.test.ts) and the agent manager. The
 * import writes real spec folders in a temporary project.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Project = { id: string; path: string; autoBuildPath: string };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	projects: [] as Project[],
	env: {} as Record<string, string>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));

vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => state.projects.find((p) => p.id === id) },
}));

vi.mock("../../project-env-file", () => ({ readProjectEnv: () => state.env }));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerLinearHandlers } from "../linear-handlers";

const KEY = "lin_test_0000";

type Answer = { status?: number; statusText?: string; body?: unknown; raw?: string } | (() => never);
type Request = { url: string; authorization: string; query: string; variables?: Record<string, unknown> };

let root: string;
let answers: Answer[];
let requests: Request[];
let started: unknown[][];
let startFails: unknown;

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args) as Promise<Record<string, unknown>>;
}

function project(): Project {
	const folder = path.join(root, "p1");
	mkdirSync(folder, { recursive: true });
	const p = { id: "p1", path: folder, autoBuildPath: ".workpilot" };
	state.projects.push(p);
	return p;
}

const ok = (data: unknown): Answer => ({ body: { data } });

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "linear-handlers-"));
	state.handlers.clear();
	state.projects = [];
	state.env = { LINEAR_API_KEY: KEY };
	answers = [];
	requests = [];
	started = [];
	startFails = undefined;
	vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string>; body: string }) => {
		const { query, variables } = JSON.parse(init.body);
		requests.push({ url, authorization: init.headers.Authorization, query, variables });
		const answer = answers.shift();
		if (!answer) throw new Error("no answer left");
		if (typeof answer === "function") answer();
		const { status = 200, statusText = "OK", body, raw } = answer as Exclude<Answer, () => never>;
		return {
			ok: status < 400,
			status,
			statusText,
			json: async () => (raw === undefined ? body : JSON.parse(raw)),
		};
	});
	const agentManager = {
		startSpecCreation: (...args: unknown[]) => {
			if (startFails !== undefined) throw startFails;
			started.push(args);
		},
	};
	registerLinearHandlers(agentManager as never, () => null);
});

afterEach(() => {
	vi.unstubAllGlobals();
	rmSync(root, { recursive: true, force: true });
});

describe("a project or a key that is missing", () => {
	const channels = [
		IPC_CHANNELS.LINEAR_GET_TEAMS,
		IPC_CHANNELS.LINEAR_GET_PROJECTS,
		IPC_CHANNELS.LINEAR_GET_ISSUES,
		IPC_CHANNELS.LINEAR_IMPORT_ISSUES,
	];

	it("refuses an unknown project on every channel", async () => {
		for (const channel of [IPC_CHANNELS.LINEAR_CHECK_CONNECTION, ...channels]) {
			expect(await call(channel, "nope")).toEqual({ success: false, error: "Project not found" });
		}
	});

	it("asks Linear nothing without a key", async () => {
		project();
		state.env = {};
		expect(await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).toEqual({
			success: true,
			data: { connected: false, error: "No Linear API key configured" },
		});
		for (const channel of channels) {
			expect(await call(channel, "p1", [])).toEqual({
				success: false,
				error: "No Linear API key configured",
			});
		}
		expect(requests).toEqual([]);
	});
});

describe("LINEAR_CHECK_CONNECTION", () => {
	it("counts the first team's issues with the project's key", async () => {
		project();
		answers.push(
			ok({ viewer: { id: "u", name: "Ada" }, teams: { nodes: [{ id: "t1", name: "Core", key: "CO" }] } }),
			ok({ issues: { nodes: [{ id: "a" }, { id: "b" }] } }),
		);
		const result = await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1");
		expect(result).toEqual({
			success: true,
			data: { connected: true, teamName: "Core", issueCount: 2, lastSyncedAt: expect.any(String) },
		});
		expect(requests.map((r) => [r.url, r.authorization])).toEqual([
			["https://api.linear.app/graphql", KEY],
			["https://api.linear.app/graphql", KEY],
		]);
		expect(requests[1].variables).toEqual({ teamId: "t1" });
	});

	it("is connected with no team and no issue", async () => {
		project();
		answers.push(ok({ viewer: { id: "u", name: "Ada" }, teams: { nodes: [] } }));
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({
			connected: true,
			teamName: undefined,
			issueCount: 0,
			lastSyncedAt: expect.any(String),
		});
		expect(requests).toHaveLength(1);
	});

	it.each([
		["Linear's first error", { errors: [{ message: "key revoked" }] }, "Linear API error: 401 - key revoked"],
		["an error field", { error: "bad key" }, "Linear API error: 401 - bad key"],
		["a message field", { message: "denied" }, "Linear API error: 401 - denied"],
		["an empty body", {}, "Linear API error: 401 - Unauthorized"],
	])("reports a refused request with %s", async (_label, body, error) => {
		project();
		answers.push({ status: 401, statusText: "Unauthorized", body });
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({ connected: false, error });
	});

	it("reports a refusal whose body is not JSON with its status text", async () => {
		project();
		answers.push({ status: 503, statusText: "Service Unavailable", raw: "<html>proxy</html>" });
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({
			connected: false,
			error: "Linear API error: 503 - Service Unavailable",
		});
	});

	it("reports GraphQL errors in a successful answer", async () => {
		project();
		answers.push({ body: { errors: [{ message: "field unknown" }] } }, { body: { errors: [{}] } });
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({
			connected: false,
			error: "field unknown",
		});
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({
			connected: false,
			error: "Linear API error",
		});
	});

	it("reports a failure that is not an Error", async () => {
		project();
		answers.push(() => {
			throw "offline";
		});
		expect((await call(IPC_CHANNELS.LINEAR_CHECK_CONNECTION, "p1")).data).toEqual({
			connected: false,
			error: "Failed to connect to Linear",
		});
	});
});

describe("teams, projects and issues", () => {
	const notAnError = (): Answer => () => {
		throw "offline";
	};

	it("lists the teams", async () => {
		project();
		answers.push(ok({ teams: { nodes: [{ id: "t1", name: "Core", key: "CO" }] } }));
		expect(await call(IPC_CHANNELS.LINEAR_GET_TEAMS, "p1")).toEqual({
			success: true,
			data: [{ id: "t1", name: "Core", key: "CO" }],
		});
		answers.push({ status: 500, statusText: "Boom", body: {} }, notAnError());
		expect(await call(IPC_CHANNELS.LINEAR_GET_TEAMS, "p1")).toEqual({
			success: false,
			error: "Linear API error: 500 - Boom",
		});
		expect(await call(IPC_CHANNELS.LINEAR_GET_TEAMS, "p1")).toEqual({
			success: false,
			error: "Failed to fetch teams",
		});
	});

	it("lists a team's projects, the team passed as a variable", async () => {
		project();
		answers.push(ok({ team: { projects: { nodes: [{ id: "lp", name: "Q4", state: "started" }] } } }));
		expect(await call(IPC_CHANNELS.LINEAR_GET_PROJECTS, "p1", "t1")).toEqual({
			success: true,
			data: [{ id: "lp", name: "Q4", state: "started" }],
		});
		expect(requests[0].variables).toEqual({ teamId: "t1" });
		answers.push({ status: 500, statusText: "Boom", body: {} }, notAnError());
		expect((await call(IPC_CHANNELS.LINEAR_GET_PROJECTS, "p1", "t1")).error).toBe(
			"Linear API error: 500 - Boom",
		);
		expect((await call(IPC_CHANNELS.LINEAR_GET_PROJECTS, "p1", "t1")).error).toBe("Failed to fetch projects");
	});

	it("lists issues with their labels flattened, filtered only by what is given", async () => {
		project();
		const issue = {
			id: "i1",
			identifier: "CO-1",
			title: "Fix",
			labels: { nodes: [{ id: "l", name: "bug", color: "#f00" }] },
		};
		answers.push(ok({ issues: { nodes: [issue] } }), ok({ issues: { nodes: [] } }));
		expect(await call(IPC_CHANNELS.LINEAR_GET_ISSUES, "p1")).toEqual({
			success: true,
			data: [{ ...issue, labels: [{ id: "l", name: "bug", color: "#f00" }] }],
		});
		expect(requests[0].variables).toEqual({});
		expect(requests[0].query).toContain("query {");
		expect(requests[0].query).toContain("issues(first: 250");

		await call(IPC_CHANNELS.LINEAR_GET_ISSUES, "p1", "t1", "lp");
		expect(requests[1].variables).toEqual({ teamId: "t1", linearProjectId: "lp" });
		expect(requests[1].query).toContain("query($teamId: ID!, $linearProjectId: ID!)");
		expect(requests[1].query).toContain(
			"filter: { team: { id: { eq: $teamId } }, project: { id: { eq: $linearProjectId } } }, first: 250",
		);

		answers.push({ status: 500, statusText: "Boom", body: {} }, notAnError());
		expect((await call(IPC_CHANNELS.LINEAR_GET_ISSUES, "p1")).error).toBe("Linear API error: 500 - Boom");
		expect((await call(IPC_CHANNELS.LINEAR_GET_ISSUES, "p1")).error).toBe("Failed to fetch issues");
	});
});

describe("LINEAR_IMPORT_ISSUES", () => {
	const full = {
		id: "i1",
		identifier: "CO-1",
		title: "Fix the \u0007login",
		description: "Steps:\n1. open",
		state: { id: "s", name: "Todo", type: "unstarted" },
		priority: 2,
		priorityLabel: "High",
		labels: { nodes: [{ id: "l1", name: "bug", color: "#f00" }, { id: "l2", name: "\u0001", color: "#0f0" }] },
		url: "https://linear.app/co/issue/CO-1",
	};
	const bare = {
		...full,
		id: "i2",
		identifier: "CO-2",
		title: "Écrire la doc",
		description: undefined,
		labels: { nodes: [] },
		url: "javascript:alert(1)",
	};
	const read = (file: string) => JSON.parse(readFileSync(file, "utf-8"));

	it("creates a spec folder per issue after the highest number, and starts its spec", async () => {
		const p = project();
		const specs = path.join(p.path, ".workpilot", "specs");
		mkdirSync(path.join(specs, "007-old"), { recursive: true });
		mkdirSync(path.join(specs, "notes"));
		writeFileSync(path.join(specs, "042-a-file"), "");
		answers.push(ok({ issues: { nodes: [full, bare] } }));

		expect(await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i1", "i2"])).toEqual({
			success: true,
			data: { success: true, imported: 2, failed: 0, errors: undefined },
		});
		expect(requests[0].variables).toEqual({ ids: ["i1", "i2"] });
		expect(readdirSync(specs).sort()).toEqual(["007-old", "008-fix-the-login", "009-ecrire-la-doc", "042-a-file", "notes"]);

		const first = path.join(specs, "008-fix-the-login");
		const description = `# Fix the login

**Linear Issue:** [CO-1](https://linear.app/co/issue/CO-1)
**Priority:** High
**Status:** Todo
**Labels:** bug

## Description

Steps:
1. open
`;
		expect(read(path.join(first, "implementation_plan.json"))).toMatchObject({
			feature: "Fix the login",
			description,
			status: "pending",
			phases: [],
		});
		expect(read(path.join(first, "requirements.json"))).toEqual({
			task_description: description,
			workflow_type: "feature",
		});
		const metadata = {
			sourceType: "linear",
			linearIssueId: "i1",
			linearIdentifier: "CO-1",
			linearUrl: "https://linear.app/co/issue/CO-1",
			category: "feature",
		};
		expect(read(path.join(first, "task_metadata.json"))).toEqual(metadata);
		expect(started[0]).toEqual(["008-fix-the-login", p.path, description, first, metadata]);

		const second = read(path.join(specs, "009-ecrire-la-doc", "requirements.json")).task_description;
		expect(second).toContain("**Linear Issue:** [CO-2]()");
		expect(second).not.toContain("**Labels:**");
		expect(second).toContain("No description provided.");
	});

	it("starts at 001 in a project without specs", async () => {
		const p = project();
		answers.push(ok({ issues: { nodes: [full] } }));
		await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i1"]);
		expect(readdirSync(path.join(p.path, ".workpilot", "specs"))).toEqual(["001-fix-the-login"]);
	});

	it("counts the issues it could not import, and imports the rest", async () => {
		project();
		answers.push(ok({ issues: { nodes: [{ ...full, identifier: "CO-9", state: null }, full] } }));
		const result = await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i9", "i1"]);
		expect(result.data).toEqual({
			success: false,
			imported: 1,
			failed: 1,
			errors: [expect.stringMatching(/^Failed to import CO-9: .+/)],
		});

		answers.push(ok({ issues: { nodes: [full] } }));
		startFails = "busy";
		expect((await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i1"])).data).toEqual({
			success: false,
			imported: 0,
			failed: 1,
			errors: ["Failed to import CO-1: Unknown error"],
		});
	});

	it("reports an import Linear refuses", async () => {
		project();
		answers.push({ status: 500, statusText: "Boom", body: {} }, () => {
			throw "offline";
		});
		expect(await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i1"])).toEqual({
			success: false,
			error: "Linear API error: 500 - Boom",
		});
		expect(await call(IPC_CHANNELS.LINEAR_IMPORT_ISSUES, "p1", ["i1"])).toEqual({
			success: false,
			error: "Failed to import issues",
		});
	});
});
