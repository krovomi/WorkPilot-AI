import { CircleDot } from "lucide-react";
import type { TrackerKind } from "../../../shared/tracker-links";
import AzureDevOpsLogo from "../../assets/logos/azure-devops.svg";
import JiraLogo from "../../assets/logos/jira.svg";
import { cn } from "../../lib/utils";

const LOGOS: Partial<Record<TrackerKind, string>> = {
	jira: JiraLogo,
	"azure-devops": AzureDevOpsLogo,
};

/** The tracker's logo; the forges, which ship none, get the issue mark. */
export function TrackerLogo({
	tracker,
	alt,
	className,
}: {
	readonly tracker: TrackerKind;
	readonly alt: string;
	readonly className?: string;
}) {
	const logo = LOGOS[tracker];
	if (logo) return <img src={logo} alt={alt} className={cn("h-3 w-3", className)} />;
	return <CircleDot className={cn("h-3 w-3", className)} aria-label={alt} />;
}
