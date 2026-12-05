/**
 * History rewrite store: a split put back as its one commit, edited messages,
 * a plan made from a trimmed base, an apply that sends the edited steps, and
 * the branch and history readers that keep the page usable on a failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RewritePlan, RewriteStep } from "../../../shared/types/git-surgeon";
import { undoStep, useGitRewriteStore } from "../git-rewrite-store";

const step = (id: string, kind: RewriteStep["kind"], sources: string[], message = id): RewriteStep => ({
	id,
	kind,
	sources,
	message,
	reason: "",
	paths: kind === "split" ? [`${id}.ts`] : [],
	author: "Ana",
});

const plan = {
	base: "base",
	head: "head",
	commits: [
		{ sha: "a", message: "big commit" },
		{ sha: "b", message: "fix" },
	],
	plan: [
		step("s1", "split", ["a"], "feat: part 1"),
		step("s2", "split", ["a"], "feat: part 2"),
		step("r1", "reword", ["b"], "fix: typo"),
	],
} as unknown as RewritePlan;

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useGitRewriteStore.getState();

beforeEach(() => {
	api = {
		planGitRewrite: vi.fn(),
		applyGitRewrite: vi.fn(),
		listGitBranches: vi.fn().mockResolvedValue({ branches: [] }),
		deleteMergedBranches: vi.fn(),
		gitSurgeonHistory: vi.fn().mockResolvedValue({ months: [] }),
	};
	vi.stubGlobal("electronAPI", api);
	useGitRewriteStore.setState({ base: "", ai: false, branches: null, deletion: null, months: [], error: null });
	store().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("undoing a step", () => {
	it("puts a split back as the one commit it came from", () => {
		const undone = undoStep(plan.plan, plan, "s2");
		expect(undone.map((s) => [s.kind, s.sources[0], s.message])).toEqual([
			["keep", "a", "big commit"],
			["reword", "b", "fix: typo"],
		]);
		expect(undone[0].id).toBe("s2-k0");
	});

	it("leaves the steps as they are for an unknown id", () => {
		expect(undoStep(plan.plan, plan, "zz")).toBe(plan.plan);
	});

	it("keeps an empty message for a commit the plan does not list", () => {
		const steps = [step("r9", "reword", ["unknown"])];
		expect(undoStep(steps, plan, "r9")[0].message).toBe("");
	});
});

describe("the plan", () => {
	it("is made from the trimmed base, with or without AI", async () => {
		api.planGitRewrite.mockResolvedValue(plan);
		store().setBase("  main ");
		store().setAi(true);
		await store().makePlan("/repo");
		expect(api.planGitRewrite).toHaveBeenLastCalledWith({ projectPath: "/repo", base: "main", ai: true });
		expect(store()).toMatchObject({ phase: "ready", steps: plan.plan });
		store().setBase("   ");
		await store().makePlan("/repo");
		expect(api.planGitRewrite).toHaveBeenLastCalledWith({ projectPath: "/repo", base: undefined, ai: true });
	});

	it("shows why no plan could be made", async () => {
		api.planGitRewrite.mockRejectedValue(new Error("detached HEAD"));
		await store().makePlan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "detached HEAD" });
		api.planGitRewrite.mockRejectedValue("refused");
		await store().makePlan("/repo");
		expect(store().error).toBe("refused");
	});

	it("edits a message, keeps a step as is, and restores the plan", async () => {
		api.planGitRewrite.mockResolvedValue(plan);
		await store().makePlan("/repo");
		store().setMessage("r1", "fix: the typo");
		expect(store().steps[2].message).toBe("fix: the typo");
		store().keepAsIs("s1");
		expect(store().steps).toHaveLength(2);
		store().restore();
		expect(store().steps).toBe(plan.plan);
	});

	it("keeps nothing as is, restores nothing and applies nothing without a plan", async () => {
		store().keepAsIs("s1");
		store().restore();
		expect(store().steps).toEqual([]);
		await store().apply("/repo");
		expect(api.applyGitRewrite).not.toHaveBeenCalled();
	});
});

describe("applying", () => {
	it("sends the edited steps, then reads the branches and the history", async () => {
		api.planGitRewrite.mockResolvedValue(plan);
		await store().makePlan("/repo");
		store().setMessage("r1", "fix: edited");
		api.applyGitRewrite.mockResolvedValue({ branch: "feature-rewritten" });
		await store().apply("/repo");
		expect(api.applyGitRewrite).toHaveBeenCalledWith({
			projectPath: "/repo",
			plan: {
				base: "base",
				head: "head",
				plan: [
					{ kind: "split", sources: ["a"], message: "feat: part 1", paths: ["s1.ts"] },
					{ kind: "split", sources: ["a"], message: "feat: part 2", paths: ["s2.ts"] },
					{ kind: "reword", sources: ["b"], message: "fix: edited", paths: [] },
				],
			},
		});
		expect(store()).toMatchObject({ phase: "done", result: { branch: "feature-rewritten" } });
		await vi.waitFor(() => expect(api.gitSurgeonHistory).toHaveBeenCalledWith({ projectPath: "/repo" }));
		expect(api.listGitBranches).toHaveBeenCalledWith({ projectPath: "/repo" });
	});

	it("stays on the plan and says why the rewrite failed", async () => {
		api.planGitRewrite.mockResolvedValue(plan);
		await store().makePlan("/repo");
		api.applyGitRewrite.mockRejectedValue(new Error("dirty tree"));
		await store().apply("/repo");
		expect(store()).toMatchObject({ phase: "ready", error: "dirty tree" });
	});
});

describe("branches and history", () => {
	it("lists branches, and says why it could not", async () => {
		api.listGitBranches.mockResolvedValueOnce({ branches: [{ name: "old" }] });
		await store().loadBranches("/repo");
		expect(store()).toMatchObject({ branches: { branches: [{ name: "old" }] }, branchesBusy: false });
		api.listGitBranches.mockRejectedValueOnce(new Error("no repo"));
		await store().loadBranches("/repo");
		expect(store()).toMatchObject({ error: "no repo", branchesBusy: false });
	});

	it("deletes the chosen branches and lists them again, even on a failure", async () => {
		api.deleteMergedBranches.mockResolvedValueOnce({ deleted: ["old"] });
		await store().deleteBranches("/repo", ["old"]);
		expect(api.deleteMergedBranches).toHaveBeenCalledWith({ projectPath: "/repo", names: ["old"] });
		expect(store().deletion).toEqual({ deleted: ["old"] });
		api.deleteMergedBranches.mockRejectedValueOnce(new Error("protected"));
		await store().deleteBranches("/repo", ["main"]);
		expect(store()).toMatchObject({ error: "protected", deletion: null, branchesBusy: false });
		expect(api.listGitBranches).toHaveBeenCalledTimes(2);
	});

	it("reads the monthly history, empty when it cannot", async () => {
		api.gitSurgeonHistory.mockResolvedValueOnce({ months: [{ month: "2026-11" }] });
		await store().loadHistory("/repo");
		expect(store().months).toEqual([{ month: "2026-11" }]);
		api.gitSurgeonHistory.mockRejectedValueOnce(new Error("gone"));
		await store().loadHistory("/repo");
		expect(store().months).toEqual([]);
	});
});
