import { describe, expect, it } from "vitest";
import { providerSupportsThinking } from "./models";

describe("providerSupportsThinking", () => {
	it("knows Claude under both of its names", () => {
		// The settings call it "anthropic", the backend and the page resolver
		// "claude": the effort setting must stay on either way.
		expect(providerSupportsThinking("anthropic")).toBe(true);
		expect(providerSupportsThinking("claude")).toBe(true);
	});

	it("keeps the other thinking providers and refuses an unknown one", () => {
		expect(providerSupportsThinking("openai")).toBe(true);
		expect(providerSupportsThinking("ollama")).toBe(true);
		expect(providerSupportsThinking("unknown-provider")).toBe(false);
	});
});
