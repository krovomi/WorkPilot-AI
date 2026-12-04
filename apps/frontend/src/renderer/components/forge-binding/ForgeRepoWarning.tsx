/**
 * Says, above what a forge page lists (pull requests, issues, merge
 * requests), when the repository it comes from is not the project's own:
 * saved while the project has no git remote at all, or naming none of its
 * remotes. A project once showed another project's pull requests under its
 * own tab with nothing to tell it apart (a local-only project holding
 * `GITHUB_REPO` copied from another one); its issues page and the GitLab
 * pages showed the same repository silently. The check is the main
 * process's (`repoBinding` of each forge's connection check); the fix lives
 * on the forge's settings page (`ForgeBindingNotice`).
 */

import { AlertTriangle, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ForgeBinding } from "../../../shared/types";
import { Button } from "../ui/button";

interface ForgeRepoWarningProps {
	readonly binding: ForgeBinding | null | undefined;
	/** The repository the page lists, as the forge names it. */
	readonly repoName: string | null | undefined;
	readonly onOpenSettings?: () => void;
}

export function ForgeRepoWarning({
	binding,
	repoName,
	onOpenSettings,
}: ForgeRepoWarningProps) {
	const { t } = useTranslation("common");
	if (!binding || (binding.status !== "noRemote" && binding.status !== "mismatch")) {
		return null;
	}
	const repo = repoName || binding.saved || "";
	const kind = binding.status === "noRemote" ? "noRemote" : "mismatch";

	return (
		<div
			role="alert"
			className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3"
			data-testid={`forge-repo-binding-${kind}`}
		>
			<div className="flex items-start gap-3">
				<AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
				<div className="flex-1 space-y-1">
					<p className="text-sm font-medium text-foreground">
						{t(`forgeRepoBinding.${kind}Title`, { repo })}
					</p>
					<p className="text-xs text-muted-foreground">
						{t(`forgeRepoBinding.${kind}Description`)}
					</p>
				</div>
				{onOpenSettings && (
					<Button variant="outline" size="sm" onClick={onOpenSettings} className="shrink-0">
						<Settings className="h-3 w-3 mr-2" />
						{t("forgeRepoBinding.fixInSettings")}
					</Button>
				)}
			</div>
		</div>
	);
}
