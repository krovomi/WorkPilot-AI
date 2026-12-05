/**
 * The Jira panel's own choices, above its search box: three quick filters
 * Jira runs (« My tickets », « Current sprint », « Unfinished ») and a JQL of
 * the person's own, applied with Enter or « Apply ». The words typed in the
 * search box, the type and the status go to Jira too (`use-jira-search.ts`).
 */
import { Code2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import type { JiraChoices } from "./use-jira-search";

interface JiraSearchBarProps {
	readonly choices: JiraChoices;
	readonly onChange: (choices: JiraChoices) => void;
}

type Toggle = "mine" | "currentSprint" | "openOnly";
const TOGGLES: readonly Toggle[] = ["mine", "currentSprint", "openOnly"];
/** The runner's bound on a JQL. */
const MAX_JQL = 2000;

export function JiraSearchBar({ choices, onChange }: JiraSearchBarProps) {
	const { t } = useTranslation("settings");
	const [jqlOpen, setJqlOpen] = useState(choices.jql !== "");
	const [draft, setDraft] = useState(choices.jql);
	const apply = () => onChange({ ...choices, jql: draft.trim() });

	return (
		<div className="space-y-2">
			<fieldset className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0" aria-label={t("jiraImport.quickFilters")}>
				{TOGGLES.map((toggle) => (
					<Button
						key={toggle}
						type="button"
						size="sm"
						variant={choices[toggle] ? "default" : "outline"}
						className="h-7 rounded-full px-3 text-xs"
						aria-pressed={choices[toggle]}
						onClick={() => onChange({ ...choices, [toggle]: !choices[toggle] })}
					>
						{t(`jiraImport.filters.${toggle}`)}
					</Button>
				))}
				<Button
					type="button"
					size="sm"
					variant={choices.jql ? "default" : "ghost"}
					className={cn("h-7 gap-1 px-2 text-xs", jqlOpen && !choices.jql && "bg-muted")}
					aria-expanded={jqlOpen}
					onClick={() => setJqlOpen((open) => !open)}
				>
					<Code2 className="h-3.5 w-3.5" />
					{t("jiraImport.jqlToggle")}
				</Button>
			</fieldset>
			{jqlOpen && (
				<div className="space-y-1.5">
					<Textarea
						value={draft}
						maxLength={MAX_JQL}
						rows={2}
						className="font-mono text-xs"
						placeholder={t("jiraImport.jqlPlaceholder")}
						aria-label={t("jiraImport.jqlLabel")}
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && !event.shiftKey) {
								event.preventDefault();
								apply();
							}
						}}
					/>
					<div className="flex items-center justify-between gap-2">
						<p className="text-[11px] text-muted-foreground">{t("jiraImport.jqlHint")}</p>
						<div className="flex gap-1">
							{choices.jql && (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									className="h-7 text-xs"
									onClick={() => {
										setDraft("");
										onChange({ ...choices, jql: "" });
									}}
								>
									{t("jiraImport.jqlClear")}
								</Button>
							)}
							<Button
								type="button"
								size="sm"
								className="h-7 text-xs"
								disabled={draft.trim() === choices.jql}
								onClick={apply}
							>
								{t("jiraImport.jqlApply")}
							</Button>
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
