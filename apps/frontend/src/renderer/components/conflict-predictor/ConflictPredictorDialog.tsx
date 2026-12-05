import {
	AlertTriangle,
	Check,
	Copy,
	FileText,
	GitBranch,
	GitMerge,
	Loader2,
	RefreshCw,
	Shield,
	Target,
	TriangleAlert,
	Users,
	Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Notice } from "../charter";
import "../charter/charter.css";
import {
	startConflictPrediction,
	useConflictPredictorStore,
} from "../../stores/conflict-predictor-store";
import { useProjectStore } from "../../stores/project-store";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "../ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Progress } from "../ui/progress";
import { ScrollArea } from "../ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs";

/**
 * ConflictPredictorDialog — AI-powered conflict prediction dialog.
 *
 * Shows a dialog where users can analyze potential conflicts between
 * worktrees and branches before they occur.
 *
 * Usage:
 *   const { openDialog, closeDialog, isOpen } = useConflictPredictorStore();
 *   <ConflictPredictorDialog />
 */
export function ConflictPredictorDialog() {
	const { t } = useTranslation(["conflictPredictor", "common", "navigation"]);
	const [copied, setCopied] = useState(false);
	const [copyFailed, setCopyFailed] = useState(false);
	const streamOutputRef = useRef<HTMLPreElement>(null);

	const {
		isOpen,
		closeDialog,
		phase,
		status,
		streamingOutput,
		result,
		error,
		reset,
	} = useConflictPredictorStore();

	const selectedProjectId = useProjectStore((s) => s.selectedProjectId);

	// Auto-scroll streaming output as it grows
	useEffect(() => {
		if (streamingOutput && streamOutputRef.current) {
			streamOutputRef.current.scrollTop = streamOutputRef.current.scrollHeight;
		}
	}, [streamingOutput]);

	const handleAnalyze = useCallback(() => {
		if (!selectedProjectId) return;
		startConflictPrediction(selectedProjectId);
	}, [selectedProjectId]);

	const handleRetry = useCallback(() => {
		reset();
		handleAnalyze();
	}, [handleAnalyze, reset]);

	const handleClose = useCallback(() => {
		closeDialog();
		reset();
	}, [closeDialog, reset]);

	const getRiskLevelColor = (level: string) => {
		switch (level) {
			case "critical":
				return "destructive";
			case "high":
				return "destructive";
			case "medium":
				return "secondary";
			case "low":
				return "outline";
			default:
				return "outline";
		}
	};

	const getRiskLevelIcon = (level: string) => {
		switch (level) {
			case "critical":
				return <AlertTriangle className="h-4 w-4" />;
			case "high":
				return <TriangleAlert className="h-4 w-4" />;
			case "medium":
				return <Shield className="h-4 w-4" />;
			case "low":
				return <Check className="h-4 w-4" />;
			default:
				return <Shield className="h-4 w-4" />;
		}
	};

	const getAssessmentColor = (assessment: string) => {
		if (assessment.includes("CRITICAL")) return "text-destructive";
		if (assessment.includes("HIGH")) return "text-orange-600";
		if (assessment.includes("MEDIUM")) return "text-warning";
		if (assessment.includes("LOW")) return "text-success";
		return "text-success";
	};

	interface ConflictSummary {
		risk_assessment: string;
		total_conflicts: number;
		critical_conflicts: number;
		high_conflicts: number;
		medium_conflicts: number;
	}

	interface Conflict {
		risk_level: string;
		file_path: string;
		worktree1: string;
		worktree2: string;
		description: string;
		resolution_strategy: string;
	}

	interface ConflictPredictionResult {
		summary: ConflictSummary;
		total_worktrees: number;
		active_worktrees: string[];
		conflicts_detected: Conflict[];
		recommendations: string[];
		safe_merge_order: string[];
		high_risk_areas: string[];
		modified_files: Array<{
			worktree_name: string;
			file_path: string;
			modification_type: string;
			lines_added: number;
			lines_removed: number;
		}>;
	}

	const generateReportText = (result: ConflictPredictionResult) => {
		const r = (key: string, options?: Record<string, unknown>) =>
			t(`conflictPredictor:report.${key}`, options);
		let report = `# ${r("title")}\n\n`;
		report += `**${r("riskAssessment")}:** ${result.summary.risk_assessment}\n\n`;
		report += `**${r("totalWorktrees")}:** ${result.total_worktrees}\n`;
		report += `**${r("activeWorktrees")}:** ${result.active_worktrees.join(", ")}\n\n`;

		if (result.summary.total_conflicts > 0) {
			report += `**${r("conflictsDetected")}:** ${result.summary.total_conflicts}\n`;
			report += `- ${r("critical")}: ${result.summary.critical_conflicts}\n`;
			report += `- ${r("high")}: ${result.summary.high_conflicts}\n`;
			report += `- ${r("medium")}: ${result.summary.medium_conflicts}\n\n`;
			report += `## ${r("conflicts")}\n\n`;

			result.conflicts_detected.forEach((conflict: Conflict, index: number) => {
				report += `### ${index + 1}. ${conflict.risk_level.toUpperCase()} - ${conflict.file_path}\n`;
				report += `**${r("worktreesPair")}:** ${r("versus", { first: conflict.worktree1, second: conflict.worktree2 })}\n`;
				report += `**${r("description")}:** ${conflict.description}\n`;
				report += `**${r("resolution")}:** ${conflict.resolution_strategy}\n\n`;
			});
		} else {
			report += `**✅ ${r("noConflicts")}**\n\n`;
		}

		if (result.recommendations.length > 0) {
			report += `## ${r("recommendations")}\n\n`;
			result.recommendations.forEach((rec: string, index: number) => {
				report += `${index + 1}. ${rec}\n`;
			});
			report += "\n";
		}

		if (result.safe_merge_order.length > 1) {
			report += `## ${r("safeMergeOrder")}\n\n`;
			result.safe_merge_order.forEach((worktree: string, index: number) => {
				report += `${index + 1}. ${worktree}\n`;
			});
			report += "\n";
		}

		if (result.high_risk_areas.length > 0) {
			report += `## ${r("highRiskAreas")}\n\n`;
			result.high_risk_areas.forEach((area: string) => {
				report += `- ${area}\n`;
			});
		}

		return report;
	};

	const handleCopyResults = useCallback(async () => {
		if (!result) return;

		const reportText = generateReportText(result);
		try {
			await navigator.clipboard.writeText(reportText);
		} catch {
			setCopyFailed(true);
			return;
		}
		setCopyFailed(false);
		setCopied(true);
		setTimeout(() => setCopied(false), 2000);
		// biome-ignore lint/correctness/useExhaustiveDependencies: intentional dependency omission
	}, [result, generateReportText]);

	return (
		<Dialog open={isOpen} onOpenChange={handleClose}>
			<DialogContent className="wp-scope max-w-4xl max-h-[90vh] overflow-hidden">
				<DialogHeader>
					<span className="wp-kicker">
						{t("navigation:groups.gitIntegrations")}
					</span>
					<DialogTitle className="wp-title flex items-center gap-2">
						<GitBranch className="h-5 w-5 text-primary" />
						{t("conflictPredictor:title")}
					</DialogTitle>
					<DialogDescription>
						{t("conflictPredictor:description")}
					</DialogDescription>
				</DialogHeader>

				<div className="flex flex-col h-full">
					{/* Status and Progress */}
					<div className="mb-4">
						<div className="flex items-center justify-between mb-2">
							<div className="flex items-center gap-2">
								{phase === "analyzing" && (
									<Loader2 className="h-4 w-4 animate-spin" />
								)}
								{phase === "complete" && (
									<Check className="h-4 w-4 text-success" />
								)}
								{phase === "error" && (
									<AlertTriangle className="h-4 w-4 text-destructive" />
								)}
								<span className="text-sm font-medium">
									{phase === "error"
										? t("conflictPredictor:status.analysisFailed")
										: status}
								</span>
							</div>

							{phase === "analyzing" && (
								<div className="text-xs text-muted-foreground">
									{t("conflictPredictor:status.analyzing")}
								</div>
							)}
						</div>

						{phase === "analyzing" && <Progress value={66} className="h-2" />}
					</div>

					{/* Results */}
					{result && (
						<Tabs defaultValue="overview" className="flex-1">
							<TabsList className="grid w-full grid-cols-4">
								<TabsTrigger value="overview">
									{t("conflictPredictor:tabs.overview")}
								</TabsTrigger>
								<TabsTrigger value="conflicts">
									{t("conflictPredictor:tabs.conflicts")}
								</TabsTrigger>
								<TabsTrigger value="files">
									{t("conflictPredictor:tabs.files")}
								</TabsTrigger>
								<TabsTrigger value="recommendations">
									{t("conflictPredictor:tabs.recommendations")}
								</TabsTrigger>
							</TabsList>

							<TabsContent value="overview" className="mt-4">
								<div className="space-y-4">
									{/* Risk Assessment */}
									<Card>
										<CardHeader>
											<CardTitle className="flex items-center gap-2">
												<Target className="h-5 w-5" />
												{t("conflictPredictor:result.riskLevel")}
											</CardTitle>
										</CardHeader>
										<CardContent>
											<div
												className={`text-lg font-semibold ${getAssessmentColor(result.summary.risk_assessment)}`}
											>
												{result.summary.risk_assessment}
											</div>
										</CardContent>
									</Card>

									{/* Summary Stats */}
									<div className="grid grid-cols-2 md:grid-cols-4 gap-4">
										<Card>
											<CardContent className="pt-6">
												<div className="text-2xl font-bold">
													{result.total_worktrees}
												</div>
												<p className="text-xs text-muted-foreground">
													{t("conflictPredictor:result.worktrees")}
												</p>
											</CardContent>
										</Card>
										<Card>
											<CardContent className="pt-6">
												<div className="text-2xl font-bold text-destructive">
													{result.summary.total_conflicts}
												</div>
												<p className="text-xs text-muted-foreground">
													{t("conflictPredictor:result.conflicts")}
												</p>
											</CardContent>
										</Card>
										<Card>
											<CardContent className="pt-6">
												<div className="text-2xl font-bold text-orange-600">
													{result.summary.critical_conflicts +
														result.summary.high_conflicts}
												</div>
												<p className="text-xs text-muted-foreground">
													{t("conflictPredictor:stats.highRisk")}
												</p>
											</CardContent>
										</Card>
										<Card>
											<CardContent className="pt-6">
												<div className="text-2xl font-bold text-success">
													{result.modified_files.length}
												</div>
												<p className="text-xs text-muted-foreground">
													{t("conflictPredictor:stats.filesModified")}
												</p>
											</CardContent>
										</Card>
									</div>

									{/* Active Worktrees */}
									<Card>
										<CardHeader>
											<CardTitle className="flex items-center gap-2">
												<Users className="h-5 w-5" />
												{t("conflictPredictor:result.worktreesAndBranches")}
											</CardTitle>
										</CardHeader>
										<CardContent>
											<div className="flex flex-wrap gap-2">
												{result.active_worktrees.map((worktree) => (
													<Badge key={worktree} variant="outline">
														<GitBranch className="h-3 w-3 mr-1" />
														{worktree}
													</Badge>
												))}
											</div>
										</CardContent>
									</Card>

									{/* Safe Merge Order */}
									{result.safe_merge_order.length > 1 && (
										<Card>
											<CardHeader>
												<CardTitle className="flex items-center gap-2">
													<GitMerge className="h-5 w-5" />
													{t("conflictPredictor:result.safeMergeOrder")}
												</CardTitle>
												<CardDescription>
													{t("conflictPredictor:result.safeMergeOrderDesc")}
												</CardDescription>
											</CardHeader>
											<CardContent>
												<div className="space-y-2">
													{result.safe_merge_order.map((worktree, index) => (
														<div
															key={worktree}
															className="flex items-center gap-2"
														>
															<div className="w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs flex items-center justify-center">
																{index + 1}
															</div>
															<span>{worktree}</span>
														</div>
													))}
												</div>
											</CardContent>
										</Card>
									)}
								</div>
							</TabsContent>

							<TabsContent value="conflicts" className="mt-4">
								<ScrollArea className="h-[400px]">
									<div className="space-y-3">
										{result.conflicts_detected.length === 0 ? (
											<div className="text-center py-8 text-muted-foreground">
												<Check className="h-12 w-12 mx-auto mb-4 text-success" />
												<p>{t("conflictPredictor:result.noConflicts")}</p>
											</div>
										) : (
											result.conflicts_detected.map((conflict) => (
												<Card
													key={`${conflict.worktree1}-${conflict.worktree2}-${conflict.file_path}`}
												>
													<CardHeader>
														<div className="flex items-center justify-between">
															<CardTitle className="text-base">
																{conflict.file_path}
															</CardTitle>
															<Badge
																variant={getRiskLevelColor(conflict.risk_level)}
																className="flex items-center gap-1"
															>
																{getRiskLevelIcon(conflict.risk_level)}
																{conflict.risk_level.toUpperCase()}
															</Badge>
														</div>
													</CardHeader>
													<CardContent>
														<div className="space-y-2">
															<div className="flex items-center gap-2 text-sm">
																<GitBranch className="h-4 w-4" />
																<span>
																	{conflict.worktree1} vs {conflict.worktree2}
																</span>
															</div>
															<p className="text-sm text-muted-foreground">
																{conflict.description}
															</p>
															<div className="mt-2 p-2 bg-muted rounded text-sm">
																<strong>
																	{t("conflictPredictor:result.resolution")}:
																</strong>{" "}
																{conflict.resolution_strategy}
															</div>
														</div>
													</CardContent>
												</Card>
											))
										)}
									</div>
								</ScrollArea>
							</TabsContent>

							<TabsContent value="files" className="mt-4">
								<ScrollArea className="h-[400px]">
									<div className="space-y-2">
										{result.modified_files.map((file) => (
											<div
												key={`${file.worktree_name}-${file.file_path}`}
												className="flex items-center justify-between p-3 border rounded"
											>
												<div className="flex items-center gap-2">
													<FileText className="h-4 w-4" />
													<span className="text-sm font-mono">
														{file.file_path}
													</span>
												</div>
												<div className="flex items-center gap-2">
													<Badge variant="outline">
														{file.modification_type}
													</Badge>
													<div className="text-xs text-muted-foreground">
														{file.lines_added > 0 && (
															<span className="text-success">
																+{file.lines_added}
															</span>
														)}
														{file.lines_removed > 0 && (
															<span className="text-destructive">
																-{file.lines_removed}
															</span>
														)}
													</div>
													<Badge variant="outline">{file.worktree_name}</Badge>
												</div>
											</div>
										))}
									</div>
								</ScrollArea>
							</TabsContent>

							<TabsContent value="recommendations" className="mt-4">
								<div className="space-y-4">
									<Card>
										<CardHeader>
											<CardTitle className="flex items-center gap-2">
												<Zap className="h-5 w-5" />
												{t("conflictPredictor:result.recommendations")}
											</CardTitle>
										</CardHeader>
										<CardContent>
											<div className="space-y-3">
												{result.recommendations.map((rec, index) => (
													<div
														key={rec.substring(0, 20).replaceAll(/\s+/g, "-")}
														className="flex gap-3"
													>
														<div className="w-6 h-6 rounded-full bg-primary text-primary-foreground text-xs flex items-center justify-center shrink-0">
															{index + 1}
														</div>
														<p className="text-sm">{rec}</p>
													</div>
												))}
											</div>
										</CardContent>
									</Card>

									{result.high_risk_areas.length > 0 && (
										<Card>
											<CardHeader>
												<CardTitle className="flex items-center gap-2">
													<AlertTriangle className="h-5 w-5" />
													{t("conflictPredictor:result.highRiskAreas")}
												</CardTitle>
											</CardHeader>
											<CardContent>
												<div className="space-y-2">
													{result.high_risk_areas.map((area, _index) => (
														<div
															key={area
																.substring(0, 20)
																.replaceAll(/\s+/g, "-")}
															className="flex items-center gap-2 text-sm"
														>
															<div className="w-2 h-2 rounded-full bg-destructive"></div>
															<span>{area}</span>
														</div>
													))}
												</div>
											</CardContent>
										</Card>
									)}
								</div>
							</TabsContent>
						</Tabs>
					)}

					{copyFailed && (
						<Notice tone="red" icon={AlertTriangle} role="alert">
							{t("conflictPredictor:report.copyFailed")}
						</Notice>
					)}

					{/* Error */}
					{error && (
						<Notice tone="red" icon={AlertTriangle} role="alert">
							{error}
						</Notice>
					)}

					{/* Streaming Output (for debugging) */}
					{import.meta.env?.DEV && streamingOutput && (
						<Card className="mt-4">
							<CardHeader>
								<CardTitle className="text-sm">
									{t("conflictPredictor:result.streamingOutput")}
								</CardTitle>
							</CardHeader>
							<CardContent>
								<pre
									ref={streamOutputRef}
									className="wp-code max-h-32 overflow-auto p-2 text-xs"
								>
									{streamingOutput}
								</pre>
							</CardContent>
						</Card>
					)}
				</div>

				<DialogFooter className="flex gap-2">
					{phase === "idle" && (
						<>
							<Button variant="outline" onClick={handleClose}>
								{t("conflictPredictor:actions.cancel")}
							</Button>
							<Button onClick={handleAnalyze} disabled={!selectedProjectId}>
								{t("conflictPredictor:actions.analyzeConflicts")}
							</Button>
						</>
					)}

					{phase === "analyzing" && (
						<Button variant="outline" onClick={handleClose}>
							{t("conflictPredictor:actions.cancel")}
						</Button>
					)}

					{phase === "complete" && result && (
						<>
							<Button variant="outline" onClick={handleCopyResults}>
								<Copy className="h-4 w-4 mr-2" />
								{copied
									? t("conflictPredictor:actions.copied")
									: t("conflictPredictor:actions.copy")}
							</Button>
							<Button onClick={handleAnalyze}>
								<RefreshCw className="h-4 w-4 mr-2" />
								{t("conflictPredictor:actions.reanalyze")}
							</Button>
							<Button onClick={handleClose}>
								{t("conflictPredictor:actions.close")}
							</Button>
						</>
					)}

					{phase === "error" && (
						<>
							<Button variant="outline" onClick={handleClose}>
								{t("conflictPredictor:actions.close")}
							</Button>
							<Button onClick={handleRetry}>
								<RefreshCw className="h-4 w-4 mr-2" />
								{t("conflictPredictor:actions.retry")}
							</Button>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
