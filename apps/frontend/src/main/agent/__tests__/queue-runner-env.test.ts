/**
 * Ideation and roadmap runners get the credentials of their own layers, never
 * the ones the main process carries (docs/rules/security.md, S1 and S4).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { queueRunnerEnv } from "../queue-runner-env";

const FAKE = "sk-test-0000"; // pragma: allowlist secret

describe("queueRunnerEnv", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("leaves out the credentials of the main process and keeps its paths", () => {
		vi.stubEnv("OPENAI_API_KEY", FAKE);
		vi.stubEnv("GITHUB_TOKEN", FAKE);
		vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", FAKE);
		vi.stubEnv("WORKPILOT_MARK", "kept");
		const env = queueRunnerEnv({ PYTHONHOME: "/py" }, {});
		expect(env.OPENAI_API_KEY).toBeUndefined();
		expect(env.GITHUB_TOKEN).toBeUndefined();
		expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
		expect(env.WORKPILOT_MARK).toBe("kept");
		expect(env.PYTHONHOME).toBe("/py");
		expect(env.PATH).toBeTruthy();
	});

	it("keeps the credentials the runner's own layers give it, last one winning", () => {
		vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "inherited");
		const env = queueRunnerEnv(
			{},
			{ CLAUDE_CODE_OAUTH_TOKEN: FAKE, SELECTED_LLM_PROVIDER: "claude", PYTHONUTF8: "1" },
		);
		expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(FAKE);
		expect(env.SELECTED_LLM_PROVIDER).toBe("claude");
		expect(env.PYTHONUTF8).toBe("1");
	});
});
