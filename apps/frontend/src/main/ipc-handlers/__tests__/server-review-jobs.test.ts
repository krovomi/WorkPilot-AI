/**
 * The reviews of a server project's requests run on the server: these tests
 * follow one job from start to its saved review, and the ways it can end
 * without one (cancelled, failed, nothing saved, server unreachable).
 */

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const mocks = vi.hoisted(() => ({
	authedFetch: vi.fn(),
	relayServerJob: vi.fn(),
	projects: new Map<unknown, unknown>(),
}));

vi.mock("../../server-connection", () => ({ authedFetch: mocks.authedFetch }));
vi.mock("../../server-features", () => ({ relayServerJob: mocks.relayServerJob }));
vi.mock("../server-feature-files", () => ({
	featureProject: (id: unknown) => mocks.projects.get(id),
}));

import { isRequestNumber, serverProjectOf, serverReviewJobs } from "../server-review-jobs";

const project = { id: "p 1", path: "/mirror", remote: { forge: "github" } } as unknown as Project;
const local = { id: "local", path: "/repo" } as unknown as Project;

function fakeJob() {
	const job = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
		kill: vi.fn(() => true),
	});
	mocks.relayServerJob.mockReturnValueOnce(job);
	return job;
}

function listener() {
	return { progress: vi.fn(), complete: vi.fn(), error: vi.fn() };
}

const settings = { model: "sonnet", thinkingLevel: "high" };

beforeEach(() => {
	mocks.authedFetch.mockReset();
	mocks.relayServerJob.mockReset();
	mocks.projects.clear();
	mocks.projects.set("p 1", project);
	mocks.projects.set("local", local);
});

describe("serverProjectOf and isRequestNumber", () => {
	it("knows a server project from a local or unknown one", () => {
		expect(serverProjectOf("p 1")).toBe(project);
		expect(serverProjectOf("local")).toBeUndefined();
		expect(serverProjectOf("missing")).toBeUndefined();
	});

	it("takes only positive whole numbers", () => {
		expect([1, 42].every(isRequestNumber)).toBe(true);
		expect([0, -1, 1.5, "3", null].some(isRequestNumber)).toBe(false);
	});
});

describe("reviews", () => {
	it("reads the saved reviews by fifty, once per number, and null for the rest", async () => {
		const jobs = serverReviewJobs("github", (text) => {
			if (text === "bad") throw new Error("not a review");
			return { text };
		});
		const numbers = Array.from({ length: 51 }, (_, i) => i + 1);
		mocks.authedFetch
			.mockResolvedValueOnce({ ok: true, data: { reviews: { "1": "one", "2": "bad", "3": 7 } } })
			.mockResolvedValueOnce({ ok: false });
		const found = await jobs.reviews(project, [...numbers, 1, 0, "x"]);
		expect(mocks.authedFetch).toHaveBeenCalledTimes(2);
		expect(mocks.authedFetch.mock.calls[0]).toEqual([
			`/api/features/forge/github/reviews?numbers=${numbers.slice(0, 50).join(",")}&project_id=p%201`,
			"GET",
		]);
		expect(mocks.authedFetch.mock.calls[1][0]).toBe(
			"/api/features/forge/github/reviews?numbers=51&project_id=p%201",
		);
		expect(found[1]).toEqual({ text: "one" });
		expect(found[2]).toBeNull();
		expect(found[3]).toBeNull();
		expect(found[51]).toBeNull();
		expect(Object.keys(found)).toHaveLength(51);
	});

	it("reads nothing when a server answers no reviews", async () => {
		const jobs = serverReviewJobs("gitlab", (text) => text);
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: {} });
		expect(await jobs.reviews(project, [4])).toEqual({ 4: null });
		expect(mocks.authedFetch.mock.calls[0][0]).toContain("/forge/gitlab/reviews?numbers=4&");
	});
});

describe("markPosted", () => {
	it("records the posted findings and the review id", async () => {
		const jobs = serverReviewJobs("github", (text) => text);
		mocks.authedFetch.mockResolvedValue({ ok: true });
		expect(await jobs.markPosted(project, 7, { findingIds: ["F1"], reviewId: 99 })).toBe(true);
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(
			"/api/features/forge/github/reviews/7/posted?project_id=p%201",
			"POST",
			{ finding_ids: ["F1"], review_id: 99 },
		);
		mocks.authedFetch.mockResolvedValue({ ok: false });
		expect(await jobs.markPosted(project, 7)).toBe(false);
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(expect.any(String), "POST", { finding_ids: [] });
	});

	it("records nothing for a number that is not one", async () => {
		const jobs = serverReviewJobs("github", (text) => text);
		expect(await jobs.markPosted(project, 0)).toBe(false);
		expect(mocks.authedFetch).not.toHaveBeenCalled();
	});
});

describe("start", () => {
	it("follows the job and tells the saved review", async () => {
		const jobs = serverReviewJobs("github", (text) => ({ text }));
		const job = fakeJob();
		const tell = listener();
		jobs.start(project, 5, true, settings, tell);
		expect(mocks.relayServerJob).toHaveBeenCalledWith(project, "forge/github/reviews", {
			options: { number: 5, followup: true, model: "sonnet", thinking_level: "high" },
		});
		expect(tell.progress).toHaveBeenCalledWith("fetching", 5, "Starting the review on the server...");
		expect(jobs.isRunning("p 1", 5)).toBe(true);

		// A second start of the same request does not start a second job.
		jobs.start(project, 5, false, settings, listener());
		expect(mocks.relayServerJob).toHaveBeenCalledTimes(1);

		job.stdout.emit("data", Buffer.from("noise\n[ 40%] Reading the diff  \n"));
		expect(tell.progress).toHaveBeenLastCalledWith("analyzing", 40, "Reading the diff");

		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: { reviews: { "5": "done" } } });
		job.emit("exit", 0);
		expect(jobs.isRunning("p 1", 5)).toBe(false);
		await vi.waitFor(() => expect(tell.complete).toHaveBeenCalledWith({ text: "done" }));
		expect(tell.progress).toHaveBeenLastCalledWith("complete", 100, "Review complete!");
	});

	it("sends no thinking level it does not know", () => {
		const jobs = serverReviewJobs("gitlab", (text) => text);
		fakeJob();
		jobs.start(project, 2, false, { model: "m", thinkingLevel: "ultra" }, listener());
		expect(mocks.relayServerJob.mock.calls[0][2]).toEqual({
			options: { number: 2, followup: false, model: "m" },
		});
	});

	it("refuses a number that is not one", () => {
		const jobs = serverReviewJobs("github", (text) => text);
		const tell = listener();
		jobs.start(project, -3, false, settings, tell);
		expect(tell.error).toHaveBeenCalledWith("Not a request number");
		expect(mocks.relayServerJob).not.toHaveBeenCalled();
	});

	it("tells the server's errors, or a plain failure without any", () => {
		const jobs = serverReviewJobs("github", (text) => text);
		let job = fakeJob();
		let tell = listener();
		jobs.start(project, 8, false, settings, tell);
		job.stderr.emit("data", Buffer.from("rate limited\n"));
		job.stderr.emit("data", Buffer.from("  "));
		job.emit("exit", 1);
		expect(tell.error).toHaveBeenCalledWith("rate limited");

		job = fakeJob();
		tell = listener();
		jobs.start(project, 8, false, settings, tell);
		job.emit("exit", 2);
		expect(tell.error).toHaveBeenCalledWith("The review failed on the server");
	});

	it("says when the review finished but nothing was saved, or could not be read", async () => {
		const jobs = serverReviewJobs("github", (text) => text);
		let job = fakeJob();
		let tell = listener();
		jobs.start(project, 9, false, settings, tell);
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: { reviews: {} } });
		job.emit("exit", 0);
		await vi.waitFor(() =>
			expect(tell.error).toHaveBeenCalledWith("Review completed but result not found"),
		);

		for (const failure of [new Error("offline"), "refused"]) {
			job = fakeJob();
			tell = listener();
			jobs.start(project, 9, false, settings, tell);
			mocks.authedFetch.mockRejectedValueOnce(failure);
			job.emit("exit", 0);
			await vi.waitFor(() => expect(tell.error).toHaveBeenCalledWith(String(failure).replace("Error: ", "")));
		}
		expect(tell.complete).not.toHaveBeenCalled();
	});

	it("tells nothing when the job was cancelled", () => {
		const jobs = serverReviewJobs("github", (text) => text);
		const job = fakeJob();
		const tell = listener();
		jobs.start(project, 3, false, settings, tell);
		expect(jobs.cancel("p 1", 3)).toBe(true);
		expect(job.kill).toHaveBeenCalled();
		expect(jobs.isRunning("p 1", 3)).toBe(false);
		job.emit("exit", null);
		expect(tell.error).not.toHaveBeenCalled();
		expect(tell.complete).not.toHaveBeenCalled();
		expect(jobs.cancel("p 1", 3)).toBe(false);
	});
});
