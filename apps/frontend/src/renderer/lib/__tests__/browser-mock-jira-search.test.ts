// @vitest-environment jsdom
/**
 * The browser preview has no Jira: a search, a read by keys and the project's
 * types and statuses all answer empty, never an error the panel would show.
 */

import { describe, expect, it } from "vitest";
import type { ElectronAPI } from "../../../shared/types";

describe("browser mock: Jira search", () => {
	it("finds nothing, without failing", async () => {
		Reflect.deleteProperty(window, "electronAPI");
		await import("../browser-mock");
		const api = window.electronAPI as ElectronAPI;
		await expect(api.searchJiraIssues("p1", { maxResults: 50 })).resolves.toEqual({
			success: true,
			data: { items: [], next: null },
		});
		await expect(api.getJiraIssuesByKey("p1", ["WP-1"])).resolves.toEqual({
			success: true,
			data: { items: [], missing: [] },
		});
		await expect(api.getJiraProjectMeta("p1")).resolves.toEqual({
			success: true,
			data: { issueTypes: [], statuses: [] },
		});
	});
});
