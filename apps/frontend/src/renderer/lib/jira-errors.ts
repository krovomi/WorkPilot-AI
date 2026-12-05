/**
 * A Jira failure in the app's language: the main process sends a code
 * (`shared/constants/jira.ts`) for what it recognised, and Jira's own words
 * for the rest, shown as they are.
 */
import type { TFunction } from "i18next";
import { isJiraErrorCode } from "../../shared/constants/jira";
import type { IPCResult, JiraSyncStatus } from "../../shared/types";

export function jiraErrorText(error: string | undefined, t: TFunction): string | undefined {
	if (!error) return error;
	return isJiraErrorCode(error) ? t(`settings:jiraErrors.${error}`) : error;
}

/** The same answer, its failure (if any) worded for the screen. */
export function translatedJiraResult<T>(result: IPCResult<T>, t: TFunction): IPCResult<T> {
	if (result.success) {
		const status = result.data as JiraSyncStatus | undefined;
		if (status && typeof status === "object" && "connected" in status && status.error) {
			return { ...result, data: { ...status, error: jiraErrorText(status.error, t) } as T };
		}
		return result;
	}
	return { ...result, error: jiraErrorText(result.error, t) };
}
