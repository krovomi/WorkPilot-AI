/**
 * PR review state, one entry per project and PR: a review in progress, its
 * result or error, a follow-up that remembers the reviewed result, the "new
 * commits" check kept across a refresh, and the main process events bound once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	initializePRReviewListeners,
	startFollowupReview,
	startPRReview,
	usePRReviewStore,
} from "../pr-review-store";

const store = () => usePRReviewStore.getState();
const result = (prNumber: number, extra: object = {}) =>
	({ prNumber, findings: [], ...extra }) as never;
const check = { hasNewCommits: true } as never;

let github: Record<string, ReturnType<typeof vi.fn>>;
const handlers: Record<string, (...args: unknown[]) => void> = {};

beforeEach(() => {
	github = { runPRReview: vi.fn(), runFollowupReview: vi.fn() };
	for (const name of [
		"onPRReviewProgress",
		"onPRReviewComplete",
		"onPRReviewError",
		"onGitHubAuthChanged",
	]) {
		github[name] = vi.fn((cb: (...args: unknown[]) => void) => {
			handlers[name] = cb;
		});
	}
	vi.stubGlobal("window", { electronAPI: { github } });
	usePRReviewStore.setState({ prReviews: {} });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a review", () => {
	it("runs, keeps its result, and clears the new-commits check it answered", () => {
		store().setNewCommitsCheck("p1", 7, check);
		startPRReview("p1", 7);
		expect(github.runPRReview).toHaveBeenCalledWith("p1", 7);
		const running = store().getPRReviewState("p1", 7);
		expect(running).toMatchObject({ isReviewing: true, result: null, newCommitsCheck: check });
		expect(store().getActivePRReviews("p1")).toHaveLength(1);
		expect(store().getActivePRReviews("p2")).toHaveLength(0);

		store().setPRReviewResult("p1", result(7));
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			isReviewing: false,
			result: { prNumber: 7 },
			error: null,
			newCommitsCheck: null,
			startedAt: running?.startedAt,
		});
		expect(store().getActivePRReviews("p1")).toHaveLength(0);
	});

	it("keeps the new-commits check when a result is only reloaded", () => {
		store().setNewCommitsCheck("p1", 7, check);
		store().setPRReviewResult("p1", result(7, { error: "partial" }), {
			preserveNewCommitsCheck: true,
		});
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			newCommitsCheck: check,
			error: "partial",
			startedAt: null,
		});
		store().setPRReviewResult("p1", result(8), { preserveNewCommitsCheck: true });
		expect(store().getPRReviewState("p1", 8)?.newCommitsCheck).toBeNull();
	});

	it("keeps the last result when a review fails", () => {
		store().setPRReviewResult("p1", result(7));
		store().startPRReview("p1", 7);
		store().setPRReviewError("p1", 7, "rate limited");
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			isReviewing: false,
			error: "rate limited",
			result: null,
		});
		store().setPRReviewError("p1", 9, "not found");
		expect(store().getPRReviewState("p1", 9)).toMatchObject({
			error: "not found",
			result: null,
			startedAt: null,
		});
	});

	it("updates the check of an existing entry without touching the rest", () => {
		store().setPRReviewResult("p1", result(7));
		store().setNewCommitsCheck("p1", 7, check);
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			result: { prNumber: 7 },
			newCommitsCheck: check,
		});
		expect(store().getPRReviewState("p1", 99)).toBeNull();
	});
});

describe("a follow-up review", () => {
	it("remembers the reviewed result", () => {
		store().setPRReviewResult("p1", result(7));
		startFollowupReview("p1", 7);
		expect(github.runFollowupReview).toHaveBeenCalledWith("p1", 7);
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			isReviewing: true,
			result: null,
			previousResult: { prNumber: 7 },
		});
	});

	it("warns when there is no reviewed result to follow", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		store().startFollowupReview("p1", 3);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("PR #3 without a previous result"));
		expect(store().getPRReviewState("p1", 3)?.previousResult).toBeNull();
	});
});

describe("main process events", () => {
	it("are bound once and drive the store", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		initializePRReviewListeners();
		initializePRReviewListeners();
		expect(github.onPRReviewProgress).toHaveBeenCalledOnce();

		store().startPRReview("p1", 7);
		const startedAt = store().getPRReviewState("p1", 7)?.startedAt;
		handlers.onPRReviewProgress("p1", { prNumber: 7, percent: 40 });
		expect(store().getPRReviewState("p1", 7)).toMatchObject({
			isReviewing: true,
			progress: { percent: 40 },
			startedAt,
		});
		handlers.onPRReviewProgress("p1", { prNumber: 8, percent: 1 });
		expect(store().getPRReviewState("p1", 8)?.startedAt).toBeNull();

		handlers.onPRReviewComplete("p1", result(7));
		expect(store().getPRReviewState("p1", 7)?.result).toMatchObject({ prNumber: 7 });

		handlers.onPRReviewError("p1", { prNumber: 8, error: "timeout" });
		expect(store().getPRReviewState("p1", 8)?.error).toBe("timeout");

		handlers.onGitHubAuthChanged({ oldUsername: "a", newUsername: "b" });
		expect(store().prReviews).toEqual({});
		handlers.onGitHubAuthChanged({ oldUsername: null, newUsername: "c" });
		expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('from "none" to "c"'));
	});
});
