import {
	AlertTriangle,
	Bug,
	CheckCircle,
	ChevronDown,
	ChevronUp,
	Clock,
	ExternalLink,
	GitPullRequest,
	MessageSquare,
	Sparkles,
	XCircle,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { MemoryEpisode } from "../../../shared/types";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent } from "../ui/card";
import { formatDate } from "./utils";
import { useTranslation } from "react-i18next";

interface PRReviewCardProps {
	readonly memory: MemoryEpisode;
}

interface ParsedPRReview {
	prNumber: number;
	repo: string;
	verdict: "approve" | "request_changes" | "comment";
	timestamp: string;
	summary: {
		verdict: string;
		finding_counts: {
			critical: number;
			high: number;
			medium: number;
			low: number;
		};
		total_findings: number;
	};
	keyFindings: Array<{
		severity: string;
		message: string;
		file?: string;
		line?: number;
	}>;
	patterns: string[];
	gotchas: string[];
	isFollowup: boolean;
	previousReviews?: number;
}

function parsePRReviewContent(content: string): ParsedPRReview | null {
	try {
		return JSON.parse(content);
	} catch {
		return null;
	}
}

function VerdictBadge({ verdict }: { readonly verdict: string }) {
	const { t } = useTranslation();
	switch (verdict) {
		case "approve":
			return (
				<Badge className="bg-success/10 text-success border-success/30 gap-1">
					<CheckCircle className="h-3 w-3" />
					{t("common:prReview.approved")}
				</Badge>
			);
		case "request_changes":
			return (
				<Badge className="bg-warning/10 text-warning border-warning/30 gap-1">
					<XCircle className="h-3 w-3" />
					{t("common:prReview.changesRequested")}
				</Badge>
			);
		case "comment":
			return (
				<Badge className="bg-blue-500/10 text-blue-400 border-blue-500/30 gap-1">
					<MessageSquare className="h-3 w-3" />
					{t("common:prReview.commented")}
				</Badge>
			);
		default:
			return (
				<Badge variant="outline" className="gap-1">
					{verdict}
				</Badge>
			);
	}
}

/** A known severity in the app's language; an unknown one as the review wrote it. */
function useSeverityLabel() {
	const { t } = useTranslation();
	return (severity: string) => t(`common:prReview.severity.${severity}`, { defaultValue: severity });
}

function SeverityBadge({
	severity,
	count,
}: {
	readonly severity: string;
	readonly count: number;
}) {
	const severityLabel = useSeverityLabel();
	if (count === 0) return null;

	const colorMap: Record<string, string> = {
		critical: "bg-destructive/20 text-destructive border-destructive/30",
		high: "bg-orange-500/20 text-orange-400 border-orange-500/30",
		medium: "bg-warning/20 text-warning border-warning/30",
		low: "bg-blue-500/20 text-blue-400 border-blue-500/30",
	};

	return (
		<Badge className={`${colorMap[severity] || "bg-muted"} text-xs font-mono`}>
			{count} {severityLabel(severity)}
		</Badge>
	);
}

export function PRReviewCard({ memory }: PRReviewCardProps) {
	const { t } = useTranslation();
	const severityLabel = useSeverityLabel();
	const [expanded, setExpanded] = useState(false);
	const parsed = useMemo(
		() => parsePRReviewContent(memory.content),
		[memory.content],
	);

	if (!parsed) {
		// Fallback for non-parseable content
		return (
			<Card className="bg-muted/30 border-border/50">
				<CardContent className="pt-4">
					<div className="flex items-center gap-2">
						<GitPullRequest className="h-4 w-4 text-cyan-400" />
						<Badge variant="outline">{t("context:prReviewCard.title")}</Badge>
						<span className="text-xs text-muted-foreground">
							{formatDate(memory.timestamp)}
						</span>
					</div>
					<pre className="mt-3 text-xs text-muted-foreground whitespace-pre-wrap font-mono">
						{memory.content}
					</pre>
				</CardContent>
			</Card>
		);
	}

	const { finding_counts } = parsed.summary || {
		finding_counts: { critical: 0, high: 0, medium: 0, low: 0 },
	};
	const totalFindings =
		(finding_counts?.critical || 0) +
		(finding_counts?.high || 0) +
		(finding_counts?.medium || 0) +
		(finding_counts?.low || 0);
	const hasGotchas = parsed.gotchas && parsed.gotchas.length > 0;
	const hasPatterns = parsed.patterns && parsed.patterns.length > 0;
	const hasFindings = parsed.keyFindings && parsed.keyFindings.length > 0;
	const hasExpandableContent = hasGotchas || hasPatterns || hasFindings;

	return (
		<Card className="bg-muted/30 border-border/50 hover:border-cyan-500/30 transition-colors">
			<CardContent className="pt-4 pb-4">
				{/* Header */}
				<div className="flex items-start justify-between gap-3">
					<div className="flex items-start gap-3 flex-1 min-w-0">
						<div className="p-2 rounded-lg bg-cyan-500/10">
							<GitPullRequest className="h-4 w-4 text-cyan-400" />
						</div>
						<div className="flex-1 min-w-0">
							{/* PR Info Row */}
							<div className="flex items-center gap-2 flex-wrap">
								<span className="font-semibold text-foreground">
									PR #{parsed.prNumber}
								</span>
								<span
									className="text-muted-foreground text-sm truncate max-w-[200px]"
									title={parsed.repo}
								>
									{parsed.repo}
								</span>
								{parsed.isFollowup && (
									<Badge variant="secondary" className="text-xs">
										{t("common:prReview.followup")}
									</Badge>
								)}
							</div>

							{/* Verdict & Stats Row */}
							<div className="flex items-center gap-2 mt-2 flex-wrap">
								<VerdictBadge verdict={parsed.verdict} />
								{totalFindings > 0 && (
									<span className="text-xs text-muted-foreground">
										{t("context:prReviewCard.findings", { count: totalFindings })}
									</span>
								)}
							</div>

							{/* Severity Breakdown */}
							{totalFindings > 0 && (
								<div className="flex items-center gap-1.5 mt-2 flex-wrap">
									<SeverityBadge
										severity="critical"
										count={finding_counts?.critical || 0}
									/>
									<SeverityBadge
										severity="high"
										count={finding_counts?.high || 0}
									/>
									<SeverityBadge
										severity="medium"
										count={finding_counts?.medium || 0}
									/>
									<SeverityBadge
										severity="low"
										count={finding_counts?.low || 0}
									/>
								</div>
							)}

							{/* Timestamp */}
							<div className="flex items-center gap-1 mt-2 text-xs text-muted-foreground">
								<Clock className="h-3 w-3" />
								{formatDate(memory.timestamp)}
							</div>
						</div>
					</div>

					{/* Expand Button */}
					{hasExpandableContent && (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => setExpanded(!expanded)}
							className="shrink-0 gap-1"
						>
							{expanded ? (
								<>
									<ChevronUp className="h-4 w-4" />
									{t("context:memoryCard.collapse")}
								</>
							) : (
								<>
									<ChevronDown className="h-4 w-4" />
									{t("context:prReviewCard.details")}
								</>
							)}
						</Button>
					)}
				</div>

				{/* Expanded Content */}
				{expanded && (
					<div className="mt-4 space-y-4 pt-4 border-t border-border/50">
						{/* Key Findings */}
						{hasFindings && (
							<div>
								<div className="flex items-center gap-2 mb-2">
									<Bug className="h-4 w-4 text-orange-400" />
									<span className="text-sm font-medium text-foreground">
										{t("context:prReviewCard.keyFindings")}
									</span>
									<Badge variant="secondary" className="text-xs px-1.5 py-0">
										{parsed.keyFindings.length}
									</Badge>
								</div>
								<div className="space-y-2 pl-6">
									{parsed.keyFindings.slice(0, 5).map((finding) => (
										<div
											key={`${finding.severity}-${finding.message.slice(0, 20)}`}
											className="text-sm"
										>
											<div className="flex items-center gap-2">
												{(() => {
													let severityClass: string;
													if (finding.severity === "critical") {
														severityClass = "bg-destructive/20 text-destructive";
													} else if (finding.severity === "high") {
														severityClass = "bg-orange-500/20 text-orange-400";
													} else if (finding.severity === "medium") {
														severityClass = "bg-warning/20 text-warning";
													} else {
														severityClass = "bg-blue-500/20 text-blue-400";
													}
													return (
														<Badge className={`text-xs ${severityClass}`}>
															{severityLabel(finding.severity)}
														</Badge>
													);
												})()}
												{finding.file && (
													<span className="text-xs text-muted-foreground font-mono truncate max-w-[200px]">
														{finding.file}
														{finding.line ? `:${finding.line}` : ""}
													</span>
												)}
											</div>
											<p className="text-muted-foreground mt-1">
												{finding.message}
											</p>
										</div>
									))}
									{parsed.keyFindings.length > 5 && (
										<p className="text-xs text-muted-foreground">
											{t("context:prReviewCard.moreFindings", {
										count: parsed.keyFindings.length - 5,
									})}
										</p>
									)}
								</div>
							</div>
						)}

						{/* Gotchas */}
						{hasGotchas && (
							<div>
								<div className="flex items-center gap-2 mb-2">
									<AlertTriangle className="h-4 w-4 text-destructive" />
									<span className="text-sm font-medium text-foreground">
										{t("context:prReviewCard.gotchas")}
									</span>
									<Badge variant="secondary" className="text-xs px-1.5 py-0">
										{parsed.gotchas.length}
									</Badge>
								</div>
								<ul className="space-y-1 pl-6">
									{parsed.gotchas.map((gotcha) => (
										<li
											key={gotcha.slice(0, 50)}
											className="text-sm text-destructive/80 py-1 pl-4 relative before:content-['•'] before:absolute before:left-0 before:text-destructive/50"
										>
											{gotcha}
										</li>
									))}
								</ul>
							</div>
						)}

						{/* Patterns */}
						{hasPatterns && (
							<div>
								<div className="flex items-center gap-2 mb-2">
									<Sparkles className="h-4 w-4 text-purple-400" />
									<span className="text-sm font-medium text-foreground">
										{t("context:prReviewCard.patterns")}
									</span>
									<Badge variant="secondary" className="text-xs px-1.5 py-0">
										{parsed.patterns.length}
									</Badge>
								</div>
								<div className="flex flex-wrap gap-2 pl-6">
									{parsed.patterns.map((pattern) => {
										// The memory is stored JSON: a pattern that is not text is shown as JSON, never rendered as an object.
										const text = typeof pattern === "string" ? pattern : JSON.stringify(pattern);
										return (
											<Badge key={text.slice(0, 50)} variant="secondary" className="text-xs bg-purple-500/10 text-purple-400">
												{text}
											</Badge>
										);
									})}
								</div>
							</div>
						)}

						{/* Link to PR */}
						{!!parsed.repo && !!parsed.prNumber && (
							<div className="pt-2">
								<Button
									variant="ghost"
									size="sm"
									className="text-xs text-muted-foreground hover:text-foreground gap-1"
									onClick={() =>
										window.open(
											`https://github.com/${parsed.repo}/pull/${parsed.prNumber}`,
											"_blank",
										)
									}
								>
									<ExternalLink className="h-3 w-3" />
									{t("context:prReviewCard.viewOnGitHub")}
								</Button>
							</div>
						)}
					</div>
				)}
			</CardContent>
		</Card>
	);
}
