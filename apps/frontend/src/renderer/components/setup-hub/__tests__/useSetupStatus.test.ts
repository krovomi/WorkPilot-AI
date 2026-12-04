import type { ProjectEnvConfig } from "@shared/types/project";
import { describe, expect, it } from "vitest";
import {
	computeSetupCategories,
	type SetupItem,
} from "../useSetupStatus";

/** Minimal env config; the tests only set the fields they read. */
const env = (overrides: Partial<ProjectEnvConfig> = {}): ProjectEnvConfig =>
	({ ...overrides }) as ProjectEnvConfig;

/** Pull a single item out of the computed result by category + item id. */
const find = (
	result: ReturnType<typeof computeSetupCategories>,
	categoryId: string,
	itemId: string,
): SetupItem => {
	const item = result.categories
		.find((c) => c.id === categoryId)
		?.items.find((i) => i.id === itemId);
	if (!item) throw new Error(`item ${categoryId}/${itemId} not found`);
	return item;
};

describe("computeSetupCategories", () => {
	it("with no providers and empty env, everything is 'todo' and percent is low", () => {
		const result = computeSetupCategories({}, env());
		expect(result.completed).toBe(0);
		expect(result.percent).toBe(0);
		// AI providers + 7 integrations.
		expect(result.total).toBe(8);
		expect(result.categories.every((c) => c.items.every((i) => i.state === "todo"))).toBe(
			true,
		);
	});

	it("orders categories by priority (AI before integrations)", () => {
		const result = computeSetupCategories({}, env());
		expect(result.categories.map((c) => c.id)).toEqual(["ai", "integrations"]);
	});

	it("marks AI providers 'done' when at least one provider is configured", () => {
		const result = computeSetupCategories(
			{ anthropic: true, openai: false, ollama: false },
			env(),
		);
		const providers = find(result, "ai", "providers");
		expect(providers.state).toBe("done");
		expect(providers.progress).toEqual({ configured: 1, total: 3 });
	});

	it("keeps AI providers 'todo' when none are configured", () => {
		const result = computeSetupCategories(
			{ anthropic: false, openai: false },
			env(),
		);
		expect(find(result, "ai", "providers").state).toBe("todo");
	});

	it("integration is 'done' only when enabled AND credential present", () => {
		const done = computeSetupCategories(
			{},
			env({ githubEnabled: true, githubToken: "ghp_xxx" }),
		);
		expect(find(done, "integrations", "github").state).toBe("done");

		const enabledNoToken = computeSetupCategories(
			{},
			env({ githubEnabled: true, githubToken: "" }),
		);
		expect(find(enabledNoToken, "integrations", "github").state).toBe("todo");

		const tokenNotEnabled = computeSetupCategories(
			{},
			env({ githubEnabled: false, githubToken: "ghp_xxx" }),
		);
		expect(find(tokenNotEnabled, "integrations", "github").state).toBe("todo");
	});

	it("whitespace-only credentials do not count as configured", () => {
		const result = computeSetupCategories(
			{},
			env({ jiraEnabled: true, jiraApiToken: "   " }),
		);
		expect(find(result, "integrations", "jira").state).toBe("todo");
	});

	it("CI/CD is 'done' for a real provider but not for '' or 'none'", () => {
		expect(
			find(
				computeSetupCategories({}, env({ cicdProvider: "github" })),
				"integrations",
				"cicd",
			).state,
		).toBe("done");
		expect(
			find(
				computeSetupCategories({}, env({ cicdProvider: "none" })),
				"integrations",
				"cicd",
			).state,
		).toBe("todo");
		expect(
			find(
				computeSetupCategories({}, env({ cicdProvider: "" })),
				"integrations",
				"cicd",
			).state,
		).toBe("todo");
	});

	it("notifications need an enabled channel WITH its webhook", () => {
		const ok = computeSetupCategories(
			{},
			env({ slackNotificationsEnabled: true, slackWebhookUrl: "https://hook" }),
		);
		expect(find(ok, "integrations", "notifications").state).toBe("done");

		const missingUrl = computeSetupCategories(
			{},
			env({ slackNotificationsEnabled: true, slackWebhookUrl: "" }),
		);
		expect(find(missingUrl, "integrations", "notifications").state).toBe("todo");
	});

	it.each([
		["teams", { teamsNotificationsEnabled: true, teamsWebhookUrl: "https://hook" }],
		["discord", { discordNotificationsEnabled: true, discordWebhookUrl: "https://hook" }],
		["google chat", { googleChatNotificationsEnabled: true, googleChatWebhookUrl: "https://hook" }],
		["a plain webhook", { notifyWebhookEnabled: true, notifyWebhookUrl: "https://hook" }],
	] as const)("notifications through %s alone count as done", (_channel, channel) => {
		const result = computeSetupCategories({}, env(channel));
		expect(find(result, "integrations", "notifications").state).toBe("done");
	});

	it("notifications stay to do when every channel is off", () => {
		const result = computeSetupCategories(
			{},
			env({
				teamsWebhookUrl: "https://hook",
				slackWebhookUrl: "https://hook",
				discordWebhookUrl: "https://hook",
				googleChatWebhookUrl: "https://hook",
				notifyWebhookUrl: "https://hook",
			}),
		);
		expect(find(result, "integrations", "notifications").state).toBe("todo");
	});

	it("percent reaches 100 only when every item is done", () => {
		const fullyConfigured = computeSetupCategories(
			{ anthropic: true },
			env({
				githubEnabled: true,
				githubToken: "t",
				gitlabEnabled: true,
				gitlabToken: "t",
				azureDevOpsEnabled: true,
				azureDevOpsPat: "t",
				jiraEnabled: true,
				jiraApiToken: "t",
				linearEnabled: true,
				linearApiKey: "t",
				cicdProvider: "github",
				teamsNotificationsEnabled: true,
				teamsWebhookUrl: "https://hook",
			}),
		);
		expect(fullyConfigured.percent).toBe(100);
		expect(fullyConfigured.completed).toBe(fullyConfigured.total);
	});

	it("null env keeps integrations 'todo' but still resolves AI status", () => {
		const result = computeSetupCategories({ anthropic: true }, null);
		expect(find(result, "ai", "providers").state).toBe("done");
		expect(find(result, "integrations", "github").state).toBe("todo");
	});

	describe("hasProject: false (no project selected yet)", () => {
		it("excludes integrations from the progress tally", () => {
			const result = computeSetupCategories({}, null, false);
			// Only the AI-providers item is actionable without a project.
			expect(result.total).toBe(1);
			expect(result.completed).toBe(0);
			expect(result.hasProject).toBe(false);
		});

		it("still returns the integrations category (Setup Hub needs it to render its own empty state), just uncounted", () => {
			const result = computeSetupCategories({}, null, false);
			expect(
				result.categories.find((c) => c.id === "integrations")?.items.length,
			).toBe(7);
		});

		it("percent reflects only AI providers, not the untouchable integrations", () => {
			const noProviderYet = computeSetupCategories({ anthropic: false }, null, false);
			expect(noProviderYet.percent).toBe(0);

			const providerConfigured = computeSetupCategories(
				{ anthropic: true },
				null,
				false,
			);
			expect(providerConfigured.percent).toBe(100);
		});
	});

	it("defaults hasProject to true, preserving prior behaviour for callers that don't pass it", () => {
		const result = computeSetupCategories({ anthropic: true }, env());
		expect(result.hasProject).toBe(true);
		expect(result.total).toBe(8);
	});
});
