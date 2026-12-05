import type { FragilityReport } from "@shared/types/self-healing";
import { useTranslation } from "react-i18next";
import { Panel } from "../charter";

interface FragilityChartProps {
	readonly reports: FragilityReport[];
	readonly maxItems?: number;
}

function getRiskColor(score: number): string {
	if (score >= 80) return "bg-destructive";
	if (score >= 60) return "bg-orange-500";
	if (score >= 40) return "bg-warning";
	return "bg-info";
}

function getRiskBgColor(score: number): string {
	if (score >= 80) return "bg-destructive/10";
	if (score >= 60) return "bg-orange-500/10";
	if (score >= 40) return "bg-warning/10";
	return "bg-info/10";
}

export function FragilityChart({
	reports,
	maxItems = 15,
}: FragilityChartProps) {
	const { t } = useTranslation(["selfHealing"]);
	const displayReports = reports.slice(0, maxItems);

	if (displayReports.length === 0) {
		return (
			<Panel className="text-center">
				<p className="wp-muted text-sm">
					{t("selfHealing:noFragilityData")}
				</p>
			</Panel>
		);
	}

	return (
		<Panel>
			<h4 className="wp-kicker mb-3 block">
				{t("selfHealing:fragilityRiskMap")}
			</h4>
			<div className="space-y-2">
				{displayReports.map((report) => {
					const fileName =
						report.file_path.split("/").pop() || report.file_path;
					const dirPath = report.file_path.split("/").slice(0, -1).join("/");

					return (
						<div
							key={report.file_path}
							className={`rounded p-2 ${getRiskBgColor(report.risk_score)}`}
						>
							<div className="flex items-center justify-between mb-1">
								<div className="flex-1 min-w-0 mr-2">
									<span className="text-xs font-mono text-foreground truncate block">
										{fileName}
									</span>
									{dirPath && (
										<span className="text-xs font-mono text-muted-foreground truncate block">
											{dirPath}/
										</span>
									)}
								</div>
								<span className="text-xs font-semibold text-foreground whitespace-nowrap">
									{t("selfHealing:fragilityMetrics.risk", { value: report.risk_score.toFixed(0) })}
								</span>
							</div>
							{/* Risk bar */}
							<div className="w-full bg-muted rounded-full h-1.5">
								<div
									className={`h-1.5 rounded-full transition-all ${getRiskColor(report.risk_score)}`}
									style={{ width: `${Math.min(report.risk_score, 100)}%` }}
								/>
							</div>
							{/* Metrics */}
							<div className="flex gap-3 mt-1 text-xs text-muted-foreground">
								<span>
									{t("selfHealing:fragilityMetrics.complexity", {
										value: report.cyclomatic_complexity.toFixed(0),
									})}
								</span>
								<span>
									{t("selfHealing:fragilityMetrics.churn", { value: report.git_churn_count })}
								</span>
								<span>
									{t("selfHealing:fragilityMetrics.coverage", {
										value: report.test_coverage_percent.toFixed(0),
									})}
								</span>
							</div>
						</div>
					);
				})}
			</div>
		</Panel>
	);
}
