import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { jiraErrorText, translatedJiraResult } from "./jira-errors";

const t = ((key: string) => `«${key}»`) as unknown as TFunction;

describe("a Jira failure in the app's language", () => {
	it("words a code the main process named, and leaves Jira's own words", () => {
		expect(jiraErrorText("JIRA_AUTH_FAILED", t)).toBe("«settings:jiraErrors.JIRA_AUTH_FAILED»");
		expect(jiraErrorText("Project WP not found", t)).toBe("Project WP not found");
		expect(jiraErrorText(undefined, t)).toBeUndefined();
	});

	it("words the failure of a result, or of a connection status inside it", () => {
		expect(translatedJiraResult({ success: false, error: "JIRA_UNREACHABLE" }, t)).toEqual({
			success: false,
			error: "«settings:jiraErrors.JIRA_UNREACHABLE»",
		});
		expect(
			translatedJiraResult({ success: true, data: { connected: false, error: "JIRA_NOT_CONFIGURED" } }, t),
		).toEqual({ success: true, data: { connected: false, error: "«settings:jiraErrors.JIRA_NOT_CONFIGURED»" } });
		const fine = { success: true, data: [{ id: "WP-1" }] };
		expect(translatedJiraResult(fine, t)).toBe(fine);
		const connected = { success: true, data: { connected: true } };
		expect(translatedJiraResult(connected, t)).toBe(connected);
	});
});
