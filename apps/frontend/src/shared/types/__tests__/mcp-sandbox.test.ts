/** Every reason an MCP server cannot run confined has its sentence, in English and in French. */
import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en/common.json";
import fr from "../../i18n/locales/fr/common.json";
import { MCP_SANDBOX_KINDS } from "../mcp-sandbox";

describe("MCP_SANDBOX_KINDS", () => {
	it("names a sentence for every kind but the working sandbox", () => {
		const refusals = MCP_SANDBOX_KINDS.filter((kind) => kind !== "available");
		for (const locale of [en, fr]) {
			expect(Object.keys(locale.mcpMarketplace.sandbox.kinds).sort()).toEqual([...refusals].sort());
		}
	});
});
