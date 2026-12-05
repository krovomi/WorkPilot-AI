/**
 * Server mode: the edges of a shared feature and of a server job followed
 * like a child process: a snapshot the server refuses or garbles, a file that
 * is not there to send, a job followed once a teammate started it, reads that
 * fail until the relay gives up, a job that fails or cancels, and a job's
 * status that is not one.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

const connection = vi.hoisted(() => ({ authedFetch: vi.fn() }));

vi.mock("../server-connection", () => ({ authedFetch: connection.authedFetch }));

import { isActiveJob, parseJob, pullFeature, pushFeatureFile, relayServerJob } from "../server-features";

const PROJECT_ID = "6f1c2b9e-0d4a-4c1e-9a7b-1f2e3d4c5b6a";
let dir: string;

function project(): Project {
	return { id: PROJECT_ID, name: "Shop", path: path.join(dir, "mirror") } as Project;
}

type Ended = { code: number | null; stdout: string; stderr: string };

function follow(stream: ReturnType<typeof relayServerJob>): Promise<Ended> {
	const ended: Ended = { code: null, stdout: "", stderr: "" };
	stream.stdout.on("data", (chunk: Buffer) => (ended.stdout += chunk.toString()));
	stream.stderr.on("data", (chunk: Buffer) => (ended.stderr += chunk.toString()));
	return new Promise((resolve) =>
		stream.on("exit", (code: number | null) => {
			ended.code = code;
			resolve(ended);
		}),
	);
}

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "server-features-jobs-"));
	connection.authedFetch.mockReset();
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("a feature's snapshot", () => {
	it("is an error when the server refuses it or sends no files", async () => {
		connection.authedFetch.mockResolvedValueOnce({ ok: false, error: "Forbidden" });
		expect(await pullFeature(project(), "roadmap")).toEqual({ success: false, error: "Forbidden" });
		connection.authedFetch.mockResolvedValueOnce({ ok: true, data: { files: [] } });
		expect(await pullFeature(project(), "roadmap")).toEqual({ success: false, error: "Unexpected answer from the server" });
		connection.authedFetch.mockResolvedValueOnce({ ok: true, data: "nope" });
		expect(await pullFeature(project(), "roadmap")).toEqual({ success: false, error: "Unexpected answer from the server" });
	});

	it("cannot send a file the mirror does not have", async () => {
		expect(await pushFeatureFile(project(), "roadmap", "roadmap.json")).toEqual({ success: false, error: "File not found" });
		expect(connection.authedFetch).not.toHaveBeenCalled();
	});
});

describe("a job's status", () => {
	it("is one only with a job id and a known status", () => {
		expect(parseJob({ id: "j-1", status: "paused" })).toBeNull();
		expect(parseJob({ id: "j-1", status: 3 })).toBeNull();
		expect(parseJob({ id: "../x", status: "running" })).toBeNull();
		expect(parseJob({ id: "j-1", status: "failed", error: "e".repeat(5000) })?.error).toHaveLength(4000);
		expect(isActiveJob(parseJob({ id: "j-1", status: "queued" }))).toBe(true);
		expect(isActiveJob(parseJob({ id: "j-1", status: "succeeded" }))).toBe(false);
		expect(isActiveJob(null)).toBe(false);
	});
});

describe("a server job", () => {
	it("started by a teammate is followed from its id, and its failure reported", async () => {
		connection.authedFetch.mockResolvedValueOnce({
			ok: true,
			data: { id: "j-1", status: "failed", lines: ["building", 7, "x".repeat(3000)], next: 3 },
		});
		const ended = await follow(relayServerJob(project(), "insights", { jobId: "j-1" }, { pollMs: 1 }));
		expect(connection.authedFetch.mock.calls[0]).toEqual([
			`/api/features/insights/jobs/j-1?after=0&project_id=${PROJECT_ID}`,
			"GET",
		]);
		expect(ended).toEqual({ code: 1, stdout: `building\n${"x".repeat(2000)}\n`, stderr: "The server job failed\n" });
	});

	it("keeps reading through failed reads, and gives up after too many", async () => {
		connection.authedFetch
			.mockResolvedValueOnce({ ok: false, error: "502" })
			.mockResolvedValueOnce({ ok: true, data: [] })
			.mockResolvedValueOnce({ ok: true, data: { id: "j-1", status: "running", next: 2, lines: "no" } })
			.mockResolvedValueOnce({ ok: true, data: { id: "j-1", status: "running", next: 1 } })
			.mockResolvedValueOnce({ ok: true, data: { id: "j-1", status: "cancelled" } });
		const cancelled = await follow(relayServerJob(project(), "insights", { jobId: "j-1" }, { pollMs: 1, maxFailures: 3 }));
		expect(cancelled).toEqual({ code: null, stdout: "", stderr: "" });
		// The cursor never goes back.
		expect(connection.authedFetch.mock.calls[4][0]).toContain("after=2");

		connection.authedFetch.mockReset();
		connection.authedFetch.mockResolvedValueOnce({ ok: false, error: "502" }).mockResolvedValueOnce({ ok: true, data: null });
		const lost = await follow(relayServerJob(project(), "insights", { jobId: "j-2" }, { pollMs: 1, maxFailures: 2 }));
		expect(lost).toEqual({ code: 1, stdout: "", stderr: "Lost the server job: bad answer\n" });
		connection.authedFetch.mockResolvedValueOnce({ ok: false, error: "502" });
		const refused = await follow(relayServerJob(project(), "insights", { jobId: "j-3" }, { pollMs: 1, maxFailures: 1 }));
		expect(refused.stderr).toBe("Lost the server job: 502\n");
	});

	it("ends once, with the error, when reading it throws", async () => {
		connection.authedFetch.mockRejectedValueOnce(new Error("socket hang up"));
		expect(await follow(relayServerJob(project(), "insights", { jobId: "j-1" }))).toEqual({
			code: 1,
			stdout: "",
			stderr: "socket hang up\n",
		});
		connection.authedFetch.mockRejectedValueOnce("plain failure");
		expect((await follow(relayServerJob(project(), "insights", { jobId: "j-1" }))).stderr).toBe("plain failure\n");
	});

	it("stopped before the server named it is cancelled as soon as it has an id, once", async () => {
		connection.authedFetch
			.mockResolvedValueOnce({ ok: true, data: { id: "j-9", status: "queued" } })
			.mockResolvedValueOnce({ ok: true })
			.mockResolvedValueOnce({ ok: true, data: { id: "j-9", status: "cancelled" } });
		const stream = relayServerJob(project(), "roadmap", { options: { refresh: true } }, { pollMs: 1 });
		stream.kill();
		stream.kill();
		expect(stream.killed).toBe(true);
		const ended = await follow(stream);
		expect(ended.code).toBeNull();
		expect(connection.authedFetch.mock.calls.map((c) => [c[0], c[1]])).toEqual([
			[`/api/features/roadmap/jobs?project_id=${PROJECT_ID}`, "POST"],
			[`/api/features/roadmap/jobs/j-9/cancel?project_id=${PROJECT_ID}`, "POST"],
			[`/api/features/roadmap/jobs/j-9?after=0&project_id=${PROJECT_ID}`, "GET"],
		]);
	});

	it("that succeeds but whose files cannot be read ends in error", async () => {
		connection.authedFetch
			.mockResolvedValueOnce({ ok: true, data: { id: "j-1", status: "succeeded" } })
			.mockResolvedValueOnce({ ok: false, error: "Snapshot unavailable" });
		const ended = await follow(relayServerJob(project(), "ideation", { jobId: "j-1" }));
		expect(ended).toEqual({ code: 1, stdout: "", stderr: "Snapshot unavailable\n" });
	});
});
