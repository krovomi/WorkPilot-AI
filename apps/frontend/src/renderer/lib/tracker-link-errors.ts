/**
 * A failure of a tracker link in the app's language: the link's own codes
 * (`trackerLinks:errors.*`), Jira's (`settings:jiraErrors.*`), else the
 * tracker's own words as they are.
 */
import type { TFunction } from "i18next";
import { isJiraErrorCode } from "../../shared/constants/jira";
import { isTrackerLinkErrorCode } from "../../shared/tracker-links";

export function trackerLinkErrorText(error: string | undefined, t: TFunction): string {
	if (!error) return t("trackerLinks:toast.failed");
	if (isTrackerLinkErrorCode(error)) return t(`trackerLinks:errors.${error}`);
	return isJiraErrorCode(error) ? t(`settings:jiraErrors.${error}`) : error;
}
