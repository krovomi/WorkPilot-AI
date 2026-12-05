/**
 * @vitest-environment jsdom
 */
/**
 * A PR review kept in the project's memory: the raw text when it is not a
 * review, otherwise the PR, its verdict and severity counts in the app's
 * language, and, once opened, its findings (five at most), gotchas, patterns
 * and the link to the PR.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { MemoryEpisode } from "../../../../shared/types";
import { PRReviewCard } from "../PRReviewCard";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

function memory(content: unknown): MemoryEpisode {
	return {
		id: "m1",
		type: "pr_review",
		timestamp: "2026-11-02T16:30:00Z",
		content: typeof content === "string" ? content : JSON.stringify(content),
	} as MemoryEpisode;
}

const review = (extra: Record<string, unknown> = {}) => ({
	prNumber: 42,
	repo: "acme/shop",
	verdict: "request_changes",
	timestamp: "2026-11-02",
	summary: { verdict: "request_changes", finding_counts: { critical: 1, high: 2, medium: 0, low: 3 }, total_findings: 6 },
	keyFindings: [],
	patterns: [],
	gotchas: [],
	isFollowup: false,
	...extra,
});

afterEach(() => i18n.changeLanguage("en"));

describe("a memory that is not a review", () => {
	it("is shown as it was written", () => {
		render(<PRReviewCard memory={memory("plain notes {")} />);
		expect(screen.getByText(tr("context:prReviewCard.title"))).toBeInTheDocument();
		expect(screen.getByText("plain notes {")).toBeInTheDocument();
	});
});

describe("the header", () => {
	it("shows the PR, a follow-up, the verdict and the counts per severity in the app's language", async () => {
		await i18n.changeLanguage("fr");
		render(<PRReviewCard memory={memory(review({ isFollowup: true }))} />);
		expect(screen.getByText("PR #42")).toBeInTheDocument();
		expect(screen.getByTitle("acme/shop")).toBeInTheDocument();
		expect(screen.getByText(tr("common:prReview.followup"))).toBeInTheDocument();
		expect(screen.getByText(tr("common:prReview.changesRequested"))).toBeInTheDocument();
		expect(screen.getByText(tr("context:prReviewCard.findings", { count: 6 }))).toBeInTheDocument();
		expect(screen.getByText(`1 ${tr("common:prReview.severity.critical")}`)).toBeInTheDocument();
		expect(screen.getByText(`2 ${tr("common:prReview.severity.high")}`)).toBeInTheDocument();
		expect(screen.getByText(`3 ${tr("common:prReview.severity.low")}`)).toBeInTheDocument();
		expect(screen.queryByText(new RegExp(tr("common:prReview.severity.medium")))).toBeNull();
		// Nothing to open.
		expect(screen.queryByRole("button")).toBeNull();
	});

	it.each([
		["approve", "common:prReview.approved"],
		["comment", "common:prReview.commented"],
	])("names the verdict %s", (verdict, key) => {
		render(<PRReviewCard memory={memory(review({ verdict }))} />);
		expect(screen.getByText(tr(key))).toBeInTheDocument();
	});

	it("shows an unknown verdict as written, and no counts without a summary", () => {
		render(<PRReviewCard memory={memory(review({ verdict: "dismissed", summary: undefined }))} />);
		expect(screen.getByText("dismissed")).toBeInTheDocument();
		expect(screen.queryByText(tr("context:prReviewCard.findings", { count: 0 }))).toBeNull();
	});

	it("counts the severities a summary gives, missing ones as none", () => {
		render(<PRReviewCard memory={memory(review({ summary: { finding_counts: { medium: 2 } } }))} />);
		expect(screen.getByText(tr("context:prReviewCard.findings", { count: 2 }))).toBeInTheDocument();
		expect(screen.getByText(`2 ${tr("common:prReview.severity.medium")}`)).toBeInTheDocument();
	});

	it("shows a summary without counts as no findings", () => {
		render(<PRReviewCard memory={memory(review({ summary: { verdict: "approve" } }))} />);
		expect(screen.queryByText(/finding/)).toBeNull();
	});
});

describe("the details", () => {
	const findings = [
		{ severity: "critical", message: "SQL built from input", file: "db.ts", line: 12 },
		{ severity: "high", message: "Token in a log", file: "log.ts" },
		{ severity: "medium", message: "Missing test" },
		{ severity: "low", message: "Rename the helper" },
		{ severity: "unusual", message: "Something else" },
		{ severity: "low", message: "A sixth one" },
	];

	it("lists five findings, the gotchas and patterns, and opens the PR", () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		render(<PRReviewCard memory={memory(review({ keyFindings: findings, gotchas: ["Mind the cache"], patterns: ["Repository pattern"] }))} />);
		fireEvent.click(screen.getByRole("button", { name: tr("context:prReviewCard.details") }));
		expect(screen.getByText(tr("context:prReviewCard.keyFindings"))).toBeInTheDocument();
		expect(screen.getByText("SQL built from input")).toBeInTheDocument();
		expect(screen.getByText("db.ts:12")).toBeInTheDocument();
		expect(screen.getByText("log.ts")).toBeInTheDocument();
		expect(screen.getByText("unusual")).toBeInTheDocument();
		expect(screen.queryByText("A sixth one")).toBeNull();
		expect(screen.getByText(tr("context:prReviewCard.moreFindings", { count: 1 }))).toBeInTheDocument();
		expect(screen.getByText("Mind the cache")).toBeInTheDocument();
		expect(screen.getByText("Repository pattern")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("context:prReviewCard.viewOnGitHub") }));
		expect(open).toHaveBeenCalledWith("https://github.com/acme/shop/pull/42", "_blank");
		fireEvent.click(screen.getByRole("button", { name: tr("context:memoryCard.collapse") }));
		expect(screen.queryByText("SQL built from input")).toBeNull();
		open.mockRestore();
	});

	it("opens on gotchas or patterns alone, without a link when the PR is unknown", () => {
		const { unmount } = render(<PRReviewCard memory={memory(review({ gotchas: ["Mind the cache"], repo: "" }))} />);
		fireEvent.click(screen.getByRole("button", { name: tr("context:prReviewCard.details") }));
		expect(screen.getByText("Mind the cache")).toBeInTheDocument();
		expect(screen.queryByText(tr("context:prReviewCard.keyFindings"))).toBeNull();
		expect(screen.queryByRole("button", { name: tr("context:prReviewCard.viewOnGitHub") })).toBeNull();
		unmount();
		render(<PRReviewCard memory={memory(review({ patterns: ["Repository pattern", { name: "Saga" }], keyFindings: undefined, gotchas: undefined }))} />);
		fireEvent.click(screen.getByRole("button", { name: tr("context:prReviewCard.details") }));
		expect(screen.getByText("Repository pattern")).toBeInTheDocument();
		// A pattern stored as an object is shown as JSON instead of breaking the card.
		expect(screen.getByText('{"name":"Saga"}')).toBeInTheDocument();
		expect(screen.queryByText(tr("context:prReviewCard.gotchas"))).toBeNull();
	});
});
