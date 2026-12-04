/**
 * Every provider a profile can name gets its own label and badge colour, not
 * the fallback of an unknown one.
 */
import { describe, expect, it } from "vitest";
import { getProviderBadgeColor, getProviderLabel } from "./provider-detection";

describe("provider labels and badges", () => {
	it.each([
		["google", "Google (Gemini)", "blue-500"],
		["mistral", "Mistral AI", "orange-400"],
		["deepseek", "DeepSeek", "cyan-500"],
		["grok", "Grok (xAI)", "red-500"],
		["meta", "Meta (Llama)", "blue-600"],
		["cursor", "Cursor", "violet-500"],
		["aws", "AWS Bedrock", "amber-500"],
		["opencode", "OpenCode", "slate-500"],
		["antigravity", "Google Antigravity", "indigo-500"],
		["pi", "pi", "rose-500"],
	])("%s", (provider, label, colour) => {
		expect(getProviderLabel(provider as never)).toBe(label);
		expect(getProviderBadgeColor(provider as never)).toContain(`text-${colour}`);
	});
});
