/**
 * Settings › Planner, the cron grammar the scheduler reads (five fields, no
 * names) with examples; « Use » puts one in the form.
 */
import { BarChart3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../ui/button";

export const CRON_EXAMPLES = [
	{ cron: "0 22 * * *", key: "daily" },
	{ cron: "*/15 * * * *", key: "every15min" },
	{ cron: "0 3 * * 1", key: "weekly" },
	{ cron: "0 0 1 * *", key: "monthly" },
	{ cron: "0 9-17 * * 1-5", key: "workHours" },
] as const;

interface CronReferenceProps {
	readonly onUse: (cron: string) => void;
}

export function CronReference({ onUse }: CronReferenceProps) {
	const { t } = useTranslation("settings");
	return (
		<section className="space-y-3" aria-labelledby="planner-cron-title">
			<div>
				<h4 id="planner-cron-title" className="flex items-center gap-2 text-sm font-semibold">
					<BarChart3 className="h-4 w-4 text-primary" />
					{t("planner.cronReference.title")}
				</h4>
				<p className="text-xs text-muted-foreground">{t("planner.cronReference.description")}</p>
			</div>
			<div className="overflow-hidden rounded-md border border-border">
				<table className="w-full text-xs">
					<thead>
						<tr className="border-b border-border bg-muted/40 text-left text-muted-foreground">
							<th className="px-3 py-2 font-medium">{t("planner.cronReference.expression")}</th>
							<th className="px-3 py-2 font-medium">{t("planner.cronReference.meaning")}</th>
							<th className="px-3 py-2">
								<span className="sr-only">{t("planner.list.columns.actions")}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{CRON_EXAMPLES.map((example) => (
							<tr key={example.cron} className="border-b border-border last:border-0">
								<td className="px-3 py-1.5">
									<code>{example.cron}</code>
								</td>
								<td className="px-3 py-1.5 text-muted-foreground">
									{t(`planner.cronReference.examples.${example.key}`)}
								</td>
								<td className="px-3 py-1.5 text-right">
									<Button
										type="button"
										size="sm"
										variant="ghost"
										aria-label={t("planner.cronReference.useLabel", { cron: example.cron })}
										onClick={() => onUse(example.cron)}
									>
										{t("planner.cronReference.use")}
									</Button>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</section>
	);
}
