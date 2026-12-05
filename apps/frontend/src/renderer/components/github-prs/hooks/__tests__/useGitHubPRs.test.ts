/**
 * @vitest-environment jsdom
 */
/**
 * The GitHub PR list hook, rendered for real against a double of the GitHub
 * IPC API and the real review store: loading and paging the list, opening a
 * PR (its details, its saved review, the new-commits check, and the races
 * when the person switches PRs quickly), and every action of the panel.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../../shared/i18n";
import type { PRReviewResult } from "../../../../../preload/api/modules/github-api";
import { usePRReviewStore } from "../../../../stores/github";
import { useGitHubPRs } from "../useGitHubPRs";

const INITIAL = usePRReviewStore.getState();
const reviews = () => usePRReviewStore.getState();

function pr(number: number, title = `PR ${number}`) {
	return { number, title, files: undefined as unknown };
}

function review(prNumber: number, overrides: Partial<PRReviewResult> = {}): PRReviewResult {
	return {
		prNumber,
		repo: "acme/shop",
		success: true,
		findings: [],
		summary: "ok",
		overallStatus: "approve",
		reviewedAt: "2026-11-01T00:00:00Z",
		reviewedCommitSha: "abc123",
		...overrides,
	} as PRReviewResult;
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

let github: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(async () => {
	usePRReviewStore.setState(INITIAL, true);
	github = {
		checkGitHubConnection: vi.fn().mockResolvedValue({
			success: true,
			data: { connected: true, repoFullName: "acme/shop" },
		}),
		listPRs: vi.fn().mockResolvedValue({ prs: [pr(1), pr(2)], hasNextPage: true, endCursor: "c1" }),
		listMorePRs: vi.fn(),
		getPRReviewsBatch: vi.fn().mockResolvedValue({}),
		getPR: vi.fn().mockResolvedValue(null),
		getPRReview: vi.fn().mockResolvedValue(null),
		checkNewCommits: vi.fn().mockResolvedValue({ hasNewCommits: false, newCommitCount: 0 }),
		runPRReview: vi.fn(),
		runFollowupReview: vi.fn(),
		cancelPRReview: vi.fn(),
		postPRReview: vi.fn(),
		postPRComment: vi.fn(),
		mergePR: vi.fn(),
		assignPR: vi.fn(),
		markReviewPosted: vi.fn(),
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = { github };
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	await i18n.changeLanguage("en");
});

async function loaded(projectId: string | undefined = "p1") {
	const hook = renderHook(({ id }) => useGitHubPRs(id), { initialProps: { id: projectId } });
	await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
	return hook;
}

describe("loading the list", () => {
	it("loads the open PRs and preloads the reviews saved for them", async () => {
		usePRReviewStore.getState().setPRReviewResult("p1", review(2));
		github.getPRReviewsBatch.mockResolvedValue({ 1: review(1, { summary: "saved" }), 3: null });
		const { result } = await loaded();
		expect(result.current).toMatchObject({
			isConnected: true,
			repoFullName: "acme/shop",
			hasMore: true,
			error: null,
		});
		expect(result.current.prs.map((p) => p.number)).toEqual([1, 2]);
		// PR 2 already had its review: only PR 1 is asked for.
		expect(github.getPRReviewsBatch).toHaveBeenCalledWith("p1", [1]);
		expect(reviews().getPRReviewState("p1", 1)?.result?.summary).toBe("saved");
		expect(result.current.getReviewStateForPR(1)).toMatchObject({ isReviewing: false, error: null });
		expect(result.current.getReviewStateForPR(9)).toBeNull();
	});

	it("asks for no review when every PR already has one", async () => {
		reviews().setPRReviewResult("p1", review(1));
		reviews().startPRReview("p1", 2);
		await loaded();
		expect(github.getPRReviewsBatch).not.toHaveBeenCalled();
	});

	it("lists nothing when GitHub is not connected", async () => {
		github.checkGitHubConnection.mockResolvedValue({ success: true, data: { connected: false } });
		const { result } = await loaded();
		expect(result.current).toMatchObject({ isConnected: false, repoFullName: null, prs: [] });
		expect(github.listPRs).not.toHaveBeenCalled();
	});

	it("keeps an empty list when GitHub returns nothing", async () => {
		github.listPRs.mockResolvedValue(null);
		const { result } = await loaded();
		expect(result.current.prs).toEqual([]);
	});

	it.each([
		["en", "Could not check the GitHub connection."],
		["fr", "Impossible de vérifier la connexion à GitHub."],
	])("says in %s that the connection could not be checked", async (lng, text) => {
		await i18n.changeLanguage(lng);
		github.checkGitHubConnection.mockResolvedValue({ success: false });
		const { result } = await loaded();
		expect(result.current).toMatchObject({ isConnected: false, error: text });
	});

	it("shows the connection check's own error when it has one", async () => {
		github.checkGitHubConnection.mockResolvedValue({ success: false, error: "Token expired" });
		const { result } = await loaded();
		expect(result.current.error).toBe("Token expired");
	});

	it("shows why the list failed, with a translated fallback", async () => {
		github.listPRs.mockRejectedValueOnce(new Error("rate limited"));
		const { result } = await loaded();
		expect(result.current).toMatchObject({ error: "rate limited", isConnected: false });

		github.listPRs.mockRejectedValueOnce("boom");
		await act(async () => result.current.refresh());
		expect(result.current.error).toBe("Could not load the pull requests.");
	});

	it("loads nothing for no project, and every action is a no-op", async () => {
		const { result } = renderHook(() => useGitHubPRs(undefined));
		expect(github.checkGitHubConnection).not.toHaveBeenCalled();
		act(() => result.current.runReview(1));
		act(() => result.current.runFollowupReview(1));
		await act(async () => result.current.loadMore());
		await act(async () => result.current.markReviewPosted(1));
		expect(await result.current.checkNewCommits(1)).toEqual({ hasNewCommits: false, newCommitCount: 0 });
		expect(await result.current.cancelReview(1)).toBe(false);
		expect(await result.current.postReview(1)).toBe(false);
		expect(await result.current.postComment(1, "x")).toBe(false);
		expect(await result.current.mergePR(1)).toBe(false);
		expect(await result.current.assignPR(1, "erin")).toBe(false);
		expect(result.current.getReviewStateForPR(1)).toBeNull();
		expect(github.runPRReview).not.toHaveBeenCalled();
		expect(github.markReviewPosted).not.toHaveBeenCalled();
	});
});

describe("loading more", () => {
	it("appends the next page without duplicates and preloads its reviews", async () => {
		github.listMorePRs.mockResolvedValue({ prs: [pr(2), pr(3)], hasNextPage: false, endCursor: null });
		github.getPRReviewsBatch.mockResolvedValueOnce({}).mockResolvedValueOnce({ 3: review(3), 2: null });
		const { result } = await loaded();
		await act(async () => result.current.loadMore());
		expect(github.listMorePRs).toHaveBeenCalledWith("p1", "c1");
		expect(result.current.prs.map((p) => p.number)).toEqual([1, 2, 3]);
		expect(result.current.hasMore).toBe(false);
		expect(reviews().getPRReviewState("p1", 3)?.result).toBeTruthy();

		// No next page: nothing more is asked.
		await act(async () => result.current.loadMore());
		expect(github.listMorePRs).toHaveBeenCalledTimes(1);
	});

	it("keeps the cursor after an empty failure answer so the person can retry", async () => {
		github.listMorePRs
			.mockResolvedValueOnce({ prs: [], hasNextPage: false, endCursor: null })
			.mockResolvedValueOnce({ prs: [pr(4)], hasNextPage: true, endCursor: "c2" });
		const { result } = await loaded();
		await act(async () => result.current.loadMore());
		expect(result.current.hasMore).toBe(true);
		await act(async () => result.current.loadMore());
		expect(github.listMorePRs).toHaveBeenLastCalledWith("p1", "c1");
		expect(result.current.prs.map((p) => p.number)).toEqual([1, 2, 4]);
	});

	it("ignores a null page", async () => {
		github.listMorePRs.mockResolvedValue(null);
		const { result } = await loaded();
		await act(async () => result.current.loadMore());
		expect(result.current.prs).toHaveLength(2);
		expect(result.current.isLoadingMore).toBe(false);
	});

	it("drops a page that arrives after a refresh", async () => {
		const page = deferred<unknown>();
		github.listMorePRs.mockReturnValue(page.promise);
		const { result } = await loaded();
		let more: Promise<void> = Promise.resolve();
		act(() => {
			more = result.current.loadMore();
		});
		expect(result.current.isLoadingMore).toBe(true);
		await act(async () => result.current.refresh());
		page.resolve({ prs: [pr(7)], hasNextPage: false, endCursor: null });
		await act(async () => more);
		expect(result.current.prs.map((p) => p.number)).toEqual([1, 2]);
	});

	it("drops the reviews of a page when a refresh happened while they loaded", async () => {
		github.listMorePRs.mockResolvedValue({ prs: [pr(5)], hasNextPage: false, endCursor: null });
		const batch = deferred<Record<number, PRReviewResult>>();
		github.getPRReviewsBatch.mockResolvedValueOnce({}).mockReturnValueOnce(batch.promise);
		const { result } = await loaded();
		let more: Promise<void> = Promise.resolve();
		act(() => {
			more = result.current.loadMore();
		});
		await waitFor(() => expect(github.getPRReviewsBatch).toHaveBeenCalledTimes(2));
		await act(async () => result.current.refresh());
		batch.resolve({ 5: review(5) });
		await act(async () => more);
		expect(reviews().getPRReviewState("p1", 5)).toBeNull();
	});

	it("shows why a page failed, unless a refresh made it irrelevant", async () => {
		github.listMorePRs.mockRejectedValueOnce(new Error("timeout"));
		const { result } = await loaded();
		await act(async () => result.current.loadMore());
		expect(result.current.error).toBe("timeout");

		const failing = deferred<unknown>();
		github.listMorePRs.mockReturnValueOnce(failing.promise);
		let more: Promise<void> = Promise.resolve();
		act(() => {
			more = result.current.loadMore();
		});
		await act(async () => result.current.refresh());
		failing.reject("late");
		await act(async () => more);
		expect(result.current.error).toBeNull();

		github.listMorePRs.mockRejectedValueOnce("odd");
		await act(async () => result.current.loadMore());
		expect(result.current.error).toBe("Could not load more pull requests.");
	});
});

describe("opening a PR", () => {
	it("shows the list entry, then the full details", async () => {
		const details = deferred<unknown>();
		github.getPR.mockReturnValue(details.promise);
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		expect(result.current).toMatchObject({ selectedPRNumber: 1, isLoadingPRDetails: true });
		expect(result.current.selectedPR?.title).toBe("PR 1");
		details.resolve({ ...pr(1, "PR 1 (full)"), files: ["a.ts"] });
		await waitFor(() => expect(result.current.selectedPR?.title).toBe("PR 1 (full)"));
		expect(result.current.isLoadingPRDetails).toBe(false);

		act(() => result.current.selectPR(null));
		expect(result.current.selectedPR).toBeNull();
	});

	it("keeps the details of the PR opened last when answers cross", async () => {
		const first = deferred<unknown>();
		github.getPR.mockReturnValueOnce(first.promise).mockResolvedValueOnce(pr(2, "PR 2 (full)"));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		act(() => result.current.selectPR(2));
		await waitFor(() => expect(result.current.selectedPR?.title).toBe("PR 2 (full)"));
		first.resolve(pr(1, "PR 1 (full)"));
		await act(async () => first.promise);
		expect(result.current.selectedPR?.title).toBe("PR 2 (full)");
	});

	it("keeps the list entry when the details fail", async () => {
		github.getPR.mockRejectedValue(new Error("404"));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		await waitFor(() => expect(result.current.isLoadingPRDetails).toBe(false));
		expect(result.current.selectedPR?.title).toBe("PR 1");
	});

	it("loads the saved review, then checks for commits pushed since", async () => {
		github.getPRReview.mockResolvedValue(review(1));
		github.checkNewCommits.mockResolvedValue({ hasNewCommits: true, newCommitCount: 2 });
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		await waitFor(() => expect(result.current.reviewResult?.prNumber).toBe(1));
		await waitFor(() =>
			expect(reviews().getPRReviewState("p1", 1)?.newCommitsCheck).toEqual({
				hasNewCommits: true,
				newCommitCount: 2,
			}),
		);
		expect(github.checkNewCommits).toHaveBeenCalledWith("p1", 1);
	});

	it("checks a review already in the store at once, without reading it again", async () => {
		reviews().setPRReviewResult("p1", review(2));
		const { result } = await loaded();
		act(() => result.current.selectPR(2));
		expect(github.getPRReview).not.toHaveBeenCalled();
		expect(github.checkNewCommits).toHaveBeenCalledWith("p1", 2);
	});

	it("leaves a running review to its events", async () => {
		reviews().startPRReview("p1", 2);
		const { result } = await loaded();
		act(() => result.current.selectPR(2));
		expect(github.getPRReview).not.toHaveBeenCalled();
		expect(github.checkNewCommits).not.toHaveBeenCalled();
	});

	it("checks nothing for a review without a commit, or no review at all", async () => {
		github.getPRReview.mockResolvedValueOnce(review(1, { reviewedCommitSha: undefined }));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		await waitFor(() => expect(result.current.reviewResult).not.toBeNull());
		act(() => result.current.selectPR(2));
		await waitFor(() => expect(github.getPRReview).toHaveBeenCalledTimes(2));
		expect(github.checkNewCommits).not.toHaveBeenCalled();
	});

	it("drops a saved review that arrives after the person opened another PR", async () => {
		const saved = deferred<PRReviewResult | null>();
		github.getPRReview.mockReturnValueOnce(saved.promise).mockResolvedValue(null);
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		act(() => result.current.selectPR(2));
		saved.resolve(review(1));
		await act(async () => saved.promise);
		expect(reviews().getPRReviewState("p1", 1)).toBeNull();
	});

	it("drops a new-commits answer for a PR the person left", async () => {
		reviews().setPRReviewResult("p1", review(1));
		reviews().setPRReviewResult("p1", review(2));
		const check = deferred<unknown>();
		github.checkNewCommits.mockReturnValueOnce(check.promise).mockReturnValueOnce(new Promise(() => undefined));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		act(() => result.current.selectPR(2));
		check.resolve({ hasNewCommits: true, newCommitCount: 5 });
		await act(async () => check.promise);
		expect(reviews().getPRReviewState("p1", 1)?.newCommitsCheck).toBeFalsy();
	});

	it("drops a new-commits answer that lands after a quick switch away and back", async () => {
		reviews().setPRReviewResult("p1", review(1));
		const firstCheck = deferred<unknown>();
		github.checkNewCommits.mockReturnValueOnce(firstCheck.promise).mockReturnValueOnce(new Promise(() => undefined));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		act(() => result.current.selectPR(1));
		firstCheck.resolve({ hasNewCommits: true, newCommitCount: 9 });
		await act(async () => firstCheck.promise);
		expect(reviews().getPRReviewState("p1", 1)?.newCommitsCheck).toBeFalsy();
	});

	it("stays quiet when a check fails after the person moved on, and warns otherwise", async () => {
		reviews().setPRReviewResult("p1", review(1));
		const aborted = deferred<unknown>();
		github.checkNewCommits
			.mockReturnValueOnce(aborted.promise)
			.mockRejectedValueOnce(new Error("offline"));
		const { result } = await loaded();
		act(() => result.current.selectPR(1));
		act(() => result.current.selectPR(null));
		aborted.reject(new Error("aborted"));
		await act(async () => aborted.promise.catch(() => undefined));
		expect(console.warn).not.toHaveBeenCalled();

		act(() => result.current.selectPR(1));
		await waitFor(() => expect(console.warn).toHaveBeenCalled());
	});

	it("drops a new-commits answer when the project changed", async () => {
		reviews().setPRReviewResult("p1", review(1));
		const check = deferred<unknown>();
		github.checkNewCommits.mockReturnValueOnce(check.promise);
		const { result, rerender, unmount } = await loaded();
		act(() => result.current.selectPR(1));
		rerender({ id: "p2" });
		check.resolve({ hasNewCommits: true, newCommitCount: 1 });
		await act(async () => check.promise);
		expect(reviews().getPRReviewState("p1", 1)?.newCommitsCheck).toBeFalsy();
		unmount();
	});
});

describe("panel actions", () => {
	it("starts a review and a follow-up review", async () => {
		const { result } = await loaded();
		act(() => result.current.runReview(1));
		act(() => result.current.runFollowupReview(2));
		expect(github.runPRReview).toHaveBeenCalledWith("p1", 1);
		expect(github.runFollowupReview).toHaveBeenCalledWith("p1", 2);
		expect(result.current.activePRReviews).toEqual([1, 2]);
	});

	it("checks new commits on demand and keeps the answer", async () => {
		github.checkNewCommits.mockResolvedValueOnce({ hasNewCommits: true, newCommitCount: 3 });
		const { result } = await loaded();
		expect(await result.current.checkNewCommits(1)).toEqual({ hasNewCommits: true, newCommitCount: 3 });
		expect(reviews().getPRReviewState("p1", 1)?.newCommitsCheck?.newCommitCount).toBe(3);

		github.checkNewCommits.mockRejectedValueOnce("nope");
		let answer: unknown;
		await act(async () => {
			answer = await result.current.checkNewCommits(1);
		});
		expect(answer).toEqual({ hasNewCommits: false, newCommitCount: 0 });
		expect(result.current.error).toBe("Could not check for new commits.");

		github.checkNewCommits.mockRejectedValueOnce(new Error("gh down"));
		await act(async () => {
			await result.current.checkNewCommits(1);
		});
		expect(result.current.error).toBe("gh down");
	});

	it.each([
		[true, "Review cancelled."],
		[false, "Review stopped: its process was no longer running."],
	])("ends the review state when cancelling (process found: %s)", async (found, message) => {
		github.cancelPRReview.mockResolvedValue(found);
		reviews().startPRReview("p1", 1);
		const { result } = await loaded();
		let answer: boolean | undefined;
		await act(async () => {
			answer = await result.current.cancelReview(1);
		});
		expect(answer).toBe(found);
		expect(reviews().getPRReviewState("p1", 1)).toMatchObject({ isReviewing: false, error: message });
	});

	it("says in French that a review was cancelled", async () => {
		await i18n.changeLanguage("fr");
		github.cancelPRReview.mockResolvedValue(true);
		const { result } = await loaded();
		await act(async () => {
			await result.current.cancelReview(1);
		});
		expect(reviews().getPRReviewState("p1", 1)?.error).toBe("Revue annulée.");
	});

	it("posts a review and reloads it to show it was posted", async () => {
		github.postPRReview.mockResolvedValue(true);
		github.getPRReview.mockResolvedValueOnce(review(1, { hasPostedFindings: true }));
		const { result } = await loaded();
		let posted: boolean | undefined;
		await act(async () => {
			posted = await result.current.postReview(1, ["f1"], { forceApprove: true });
		});
		expect(posted).toBe(true);
		expect(github.postPRReview).toHaveBeenCalledWith("p1", 1, ["f1"], { forceApprove: true });
		expect(reviews().getPRReviewState("p1", 1)?.result?.hasPostedFindings).toBe(true);
	});

	it("does not reload a review that was not posted, or that is gone", async () => {
		github.postPRReview.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		const { result } = await loaded();
		await act(async () => {
			await result.current.postReview(1);
		});
		expect(github.getPRReview).not.toHaveBeenCalled();
		await act(async () => {
			await result.current.postReview(1);
		});
		expect(reviews().getPRReviewState("p1", 1)).toBeNull();
	});

	it("posts a comment", async () => {
		github.postPRComment.mockResolvedValue(true);
		const { result } = await loaded();
		expect(await result.current.postComment(1, "LGTM")).toBe(true);
		expect(github.postPRComment).toHaveBeenCalledWith("p1", 1, "LGTM");
	});

	it("merges with squash by default and reloads the list", async () => {
		github.mergePR.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const { result } = await loaded();
		await act(async () => {
			await result.current.mergePR(1);
		});
		expect(github.mergePR).toHaveBeenCalledWith("p1", 1, "squash");
		expect(github.listPRs).toHaveBeenCalledTimes(2);
		await act(async () => {
			await result.current.mergePR(2, "rebase");
		});
		expect(github.listPRs).toHaveBeenCalledTimes(2);
	});

	it("assigns someone and reloads the list", async () => {
		github.assignPR.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const { result } = await loaded();
		await act(async () => {
			await result.current.assignPR(1, "erin");
		});
		expect(github.assignPR).toHaveBeenCalledWith("p1", 1, "erin");
		expect(github.listPRs).toHaveBeenCalledTimes(2);
		await act(async () => {
			await result.current.assignPR(1, "sam");
		});
		expect(github.listPRs).toHaveBeenCalledTimes(2);
	});

	it.each([
		["postReview", "postPRReview", "Could not post the review.", (h: ReturnType<typeof useGitHubPRs>) => h.postReview(1)],
		["postComment", "postPRComment", "Could not post the comment.", (h: ReturnType<typeof useGitHubPRs>) => h.postComment(1, "x")],
		["mergePR", "mergePR", "Could not merge the pull request.", (h: ReturnType<typeof useGitHubPRs>) => h.mergePR(1)],
		["assignPR", "assignPR", "Could not assign the pull request.", (h: ReturnType<typeof useGitHubPRs>) => h.assignPR(1, "x")],
		["cancelReview", "cancelPRReview", "Could not cancel the review.", (h: ReturnType<typeof useGitHubPRs>) => h.cancelReview(1)],
	])("%s answers false and shows why it failed", async (_name, channel, fallback, call) => {
		const { result } = await loaded();
		github[channel].mockRejectedValueOnce(new Error("forbidden"));
		let answer: unknown;
		await act(async () => {
			answer = await call(result.current);
		});
		expect(answer).toBe(false);
		expect(result.current.error).toBe("forbidden");

		github[channel].mockRejectedValueOnce(42);
		await act(async () => {
			await call(result.current);
		});
		expect(result.current.error).toBe(fallback);
	});

	it("marks a loaded review as posted", async () => {
		vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
		github.markReviewPosted.mockResolvedValue(true);
		reviews().setPRReviewResult("p1", review(1));
		const { result } = await loaded();
		await act(async () => result.current.markReviewPosted(1));
		expect(reviews().getPRReviewState("p1", 1)?.result).toMatchObject({
			hasPostedFindings: true,
			postedAt: "2026-11-29T12:00:00.000Z",
		});
		vi.useRealTimers();
	});

	it("reloads a review marked as posted before it was loaded", async () => {
		github.markReviewPosted.mockResolvedValue(true);
		github.getPRReview.mockResolvedValueOnce(review(2, { hasPostedFindings: true })).mockResolvedValueOnce(null);
		const { result } = await loaded();
		await act(async () => result.current.markReviewPosted(2));
		expect(reviews().getPRReviewState("p1", 2)?.result?.hasPostedFindings).toBe(true);
		await act(async () => result.current.markReviewPosted(3));
		expect(reviews().getPRReviewState("p1", 3)).toBeNull();
	});

	it("changes nothing when main could not mark the review", async () => {
		github.markReviewPosted.mockResolvedValue(false);
		reviews().setPRReviewResult("p1", review(1));
		const { result } = await loaded();
		await act(async () => result.current.markReviewPosted(1));
		expect(reviews().getPRReviewState("p1", 1)?.result?.hasPostedFindings).toBeFalsy();
		expect(github.getPRReview).not.toHaveBeenCalled();
	});
});
