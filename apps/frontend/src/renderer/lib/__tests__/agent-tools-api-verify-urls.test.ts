/**
 * The verification proof of a card is served by its record, never by a path:
 * the screenshot, trace and media URLs carry only the card's address.
 */
import { describe, expect, it } from "vitest";
import { verifyMediaUrl, verifyScreenshotUrl, verifyTraceUrl } from "../agent-tools-api";

const query = { projectDir: "/work/shop", specId: "001-login" };

describe("verification proof URLs", () => {
	it("address the card's record and the screenshot by its index", () => {
		expect(verifyScreenshotUrl(query, 2)).toBe(
			"/api/verify/screenshot?project_dir=%2Fwork%2Fshop&spec_id=001-login&index=2",
		);
		expect(verifyTraceUrl({ specDir: "/work/shop/.workpilot/specs/001" })).toBe(
			"/api/verify/trace?spec_dir=%2Fwork%2Fshop%2F.workpilot%2Fspecs%2F001",
		);
		expect(verifyMediaUrl(query, "video")).toBe("/api/verify/video?project_dir=%2Fwork%2Fshop&spec_id=001-login");
		expect(verifyMediaUrl(query, "walkthrough")).toMatch(/^\/api\/verify\/walkthrough\?/);
	});
});
