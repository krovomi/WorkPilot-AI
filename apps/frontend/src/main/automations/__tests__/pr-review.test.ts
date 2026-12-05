// @vitest-environment node
/**
 * The automations' PR reviews go through the GitHub PR page: asked whether a
 * review exists, started as a draft in the app window, never without one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const github = vi.hoisted(() => ({ hasPRReview: vi.fn(), startDraftPRReview: vi.fn() }));
vi.mock("../../ipc-handlers/github/pr-handlers", () => github);

import { livePRReviews } from "../pr-review";

const project = { id: "p1" } as Project;

beforeEach(() => {
	github.hasPRReview.mockReset();
	github.startDraftPRReview.mockReset().mockResolvedValue(undefined);
});

describe("livePRReviews", () => {
	it("asks the PR page whether a review exists", async () => {
		github.hasPRReview.mockReturnValue(true);
		await expect(livePRReviews(() => null).has(project, 4)).resolves.toBe(true);
		expect(github.hasPRReview).toHaveBeenCalledWith(project, 4);
	});

	it("starts a draft review in the app window, and refuses without one", async () => {
		const window = { id: 1 };
		await livePRReviews(() => window as never).start(project, 5);
		expect(github.startDraftPRReview).toHaveBeenCalledWith(project, 5, window);

		await expect(livePRReviews(() => null).start(project, 6)).rejects.toThrow("The app window is not open");
		expect(github.startDraftPRReview).toHaveBeenCalledTimes(1);
	});
});
