/**
 * README shots of the trackers and the scheduler (1.7.0): the Jira import
 * panel, a running task's « Right now » card with its linked tickets, the
 * « Link a ticket » dialog, Settings › Scheduling and Settings › AI accounts
 * with an Azure OpenAI resource. Used by capture-desktop.cjs.
 *
 * Each INIT function runs in the page before the app (page.addInitScript), so
 * it holds everything it needs: no closure over this file. Everything in it is
 * invented, like demo-data.js.
 */

/** The demo project's Jira (SHOP on an invented site) and its tickets. */
function jiraProject() {
	const o = window.__DEMO_OVERRIDES__;
	const site = "https://acme.atlassian.net";
	const day = 24 * 3600_000;
	const at = (days) => new Date(Date.now() - days * day).toISOString();
	const sprint = { id: 41, name: "SHOP Sprint 12", state: "active" };
	const next = { id: 42, name: "SHOP Sprint 13", state: "future" };
	const epicCheckout = { key: "SHOP-100", summary: "Checkout v2" };
	const epicSearch = { key: "SHOP-120", summary: "Search that forgives typos" };
	const issue = (
		key,
		title,
		type,
		state,
		category,
		priority,
		points,
		sprints,
		epic,
		tags,
		days,
	) => ({
		id: key,
		title,
		description: `${title}.`,
		state,
		stateCategory: category,
		workItemType: type,
		assignedTo: undefined,
		tags,
		priority,
		createdDate: at(days),
		updatedDate: at(days / 3),
		projectKey: "SHOP",
		url: `${site}/browse/${key}`,
		storyPoints: points,
		sprints,
		epic,
		parent: epic
			? { key: epic.key, summary: epic.summary, type: "Epic" }
			: null,
		components: ["storefront"],
	});
	const issues = [
		issue(
			"SHOP-142",
			"One-page checkout",
			"Story",
			"In Progress",
			"indeterminate",
			"High",
			8,
			[sprint],
			epicCheckout,
			["checkout"],
			9,
		),
		issue(
			"SHOP-151",
			"Show the delivery date before payment",
			"Story",
			"To Do",
			"new",
			"Medium",
			3,
			[sprint],
			epicCheckout,
			["checkout"],
			4,
		),
		issue(
			"SHOP-153",
			"Coupon codes are case-sensitive",
			"Bug",
			"To Do",
			"new",
			"High",
			2,
			[sprint],
			epicCheckout,
			["checkout", "bug"],
			2,
		),
		issue(
			"SHOP-148",
			"Search suggestions as you type",
			"Story",
			"To Do",
			"new",
			"Medium",
			5,
			[next],
			epicSearch,
			["search"],
			6,
		),
		issue(
			"SHOP-149",
			"Rank results by sales in the last 30 days",
			"Story",
			"To Do",
			"new",
			"Low",
			3,
			[next],
			epicSearch,
			["search"],
			6,
		),
		issue(
			"SHOP-157",
			"Gift wrapping option per item",
			"Story",
			"Backlog",
			"new",
			"Low",
			5,
			[],
			null,
			["checkout"],
			1,
		),
		issue(
			"SHOP-158",
			"Price filter ignores the currency",
			"Bug",
			"To Do",
			"new",
			"Highest",
			1,
			[],
			epicSearch,
			["search", "bug"],
			1,
		),
	];
	o.getProjectEnv = async () => ({
		success: true,
		data: {
			claudeAuthStatus: "authenticated",
			linearEnabled: false,
			githubEnabled: true,
			githubRepo: "acme/storefront",
			gitlabEnabled: false,
			azureDevOpsEnabled: false,
			jiraEnabled: true,
			jiraInstanceUrl: site,
			jiraProjectKey: "SHOP",
			enableFancyUi: true,
		},
	});
	o.checkJiraConnection = async () => ({
		success: true,
		data: {
			connected: true,
			instanceUrl: site,
			projectKey: "SHOP",
			issueCount: issues.length,
		},
	});
	o.getJiraProjectMeta = async () => ({
		success: true,
		data: {
			issueTypes: ["Story", "Bug", "Task", "Epic"].map((name) => ({ name })),
			statuses: ["Backlog", "To Do", "In Progress", "In Review", "Done"].map(
				(name) => ({ name }),
			),
		},
	});
	o.searchJiraIssues = async () => ({
		success: true,
		data: { items: issues, next: "page-2" },
	});
	o.getJiraIssue = async (_projectId, key) => ({
		success: true,
		data: issues.find((item) => item.id === key) ?? null,
	});
	// « One-page checkout » came from SHOP-142: the panel marks it « Imported ».
	const getTasks = o.getTasks;
	o.getTasks = async (projectId) => {
		const result = await getTasks(projectId);
		return {
			...result,
			data: result.data.map((task) =>
				task.id === "t-05"
					? {
							...task,
							executionProgress: {
								...task.executionProgress,
								startedAt: new Date(Date.now() - 23 * 60_000),
							},
							metadata: {
								...task.metadata,
								jiraIdentifier: "SHOP-142",
								jiraUrl: `${site}/browse/SHOP-142`,
								jiraState: "In Progress",
								jiraType: "Story",
								jiraStoryPoints: 8,
								jiraSprint: "SHOP Sprint 12",
								jiraEpic: "SHOP-100",
								githubIssueNumber: 87,
								githubUrl: "https://github.com/acme/storefront/issues/87",
								trackerLinks: {
									github: {
										title: "Checkout drops the address on step 3",
										linkedAt: at(1),
										comment: "c-1",
									},
								},
							},
						}
					: task,
			),
		};
	};
	o.getAvailableTrackers = async () => ({
		success: true,
		data: ["jira", "github", "azure-devops"],
	});
	o.lookupTrackerTicket = async (_projectId, tracker, key) => {
		const found = tracker === "jira" && issues.find((item) => item.id === key);
		if (!found) return { success: false, error: "TRACKER_TICKET_NOT_FOUND" };
		return {
			success: true,
			data: {
				tracker,
				key,
				url: found.url,
				title: found.title,
				state: found.state,
				type: found.workItemType,
			},
		};
	};
}

/** Settings › Scheduling: three scheduled tasks, one a chain on its way. */
function scheduledTasks() {
	const o = window.__DEMO_OVERRIDES__;
	const minute = 60_000;
	const iso = (ms) => new Date(Date.now() + ms).toISOString();
	const rule = (id, name, trigger, draft, extra = {}) => ({
		id,
		name,
		enabled: true,
		trigger: { type: "schedule", ...trigger },
		draft,
		dailyCap: 3,
		createdAt: iso(-20 * 24 * 60 * minute),
		...extra,
	});
	const storefront = {
		rules: [
			rule(
				"r-nightly",
				"Nightly quality chain",
				{
					cron: "0 2 * * 1-5",
					title: "Lint the storefront",
					prompt: "Run the linters and fix what they report.",
					chain: [
						{
							title: "Run the test suite",
							prompt: "Run every test and fix the failures.",
						},
						{
							title: "Build the release bundle",
							prompt: "Build and report the bundle size.",
						},
					],
				},
				false,
			),
			rule(
				"r-deps",
				"Weekly dependency review",
				{
					time: "09:00",
					days: [1],
					title: "Review outdated dependencies",
					prompt: "List and upgrade safe updates.",
				},
				true,
			),
			rule(
				"r-a11y",
				"Accessibility sweep",
				{
					cron: "30 14 1 * *",
					title: "Accessibility sweep",
					prompt: "Audit the checkout pages (WCAG 2.2 AA).",
				},
				true,
				{ enabled: false },
			),
		],
		chains: {
			"r-nightly": {
				at: iso(-5 * 60 * minute),
				steps: [
					{ specId: "031-lint", title: "Lint the storefront", state: "done" },
					{
						specId: "032-tests",
						title: "Run the test suite",
						state: "running",
					},
					{
						specId: "033-build",
						title: "Build the release bundle",
						state: "waiting",
					},
				],
			},
		},
		nextRuns: {
			"r-nightly": iso(9 * 60 * minute),
			"r-deps": iso(2.5 * 24 * 60 * minute),
		},
		statuses: {
			"r-nightly": {
				lastRunAt: iso(-5 * 60 * minute),
				createdToday: 3,
				deferred: 0,
			},
			"r-deps": {
				lastRunAt: iso(-4.5 * 24 * 60 * minute),
				createdToday: 0,
				deferred: 0,
			},
			"r-a11y": { createdToday: 0, deferred: 0 },
		},
		activity: [],
	};
	const api = {
		rules: [
			rule(
				"r-contract",
				"API contract tests",
				{
					cron: "*/30 8-18 * * 1-5",
					title: "Run the contract tests",
					prompt: "Run the Pact tests against staging.",
				},
				false,
			),
		],
		nextRuns: { "r-contract": iso(18 * minute) },
		statuses: {
			"r-contract": {
				lastRunAt: iso(-12 * minute),
				createdToday: 6,
				deferred: 0,
			},
		},
		activity: [],
	};
	const states = { "mock-project-1": storefront, "mock-project-2": api };
	const fail = async () => ({ success: false, error: "demo" });
	o.automations = {
		get: async (projectId) =>
			states[projectId]
				? { success: true, data: states[projectId] }
				: { success: true, data: { rules: [], statuses: {}, activity: [] } },
		save: fail,
		remove: fail,
		run: fail,
		onEvent: () => () => {},
		schedulerStatus: async () => ({
			success: true,
			data: {
				running: true,
				checkSeconds: 30,
				lastCheckAt: iso(-12_000),
				nextCheckAt: iso(18_000),
			},
		}),
		startScheduler: fail,
		stopScheduler: fail,
	};
}

/** AI accounts with an Azure OpenAI resource next to the others. */
function azureOpenAI() {
	const o = window.__DEMO_OVERRIDES__;
	const getSettings = o.__wrap.getSettings;
	o.__wrap.getSettings = (r) => {
		const wrapped = getSettings(r);
		if (!wrapped?.data) return wrapped;
		return {
			...wrapped,
			data: {
				...wrapped.data,
				globalAzureOpenAIApiKey: "••••••••",
				globalAzureOpenAIEndpoint: "https://acme-prod.openai.azure.com",
				globalAzureOpenAIDeployments: "gpt-5-mini, gpt-5",
				"testResult_azure-openai": wrapped.data.testResult_openai,
			},
		};
	};
}

/** A task's detail (« One-page checkout » by default), opened on its Overview tab. */
async function openRunningTask(page, title = "One-page checkout") {
	await page.waitForTimeout(1500);
	await page.getByText(title, { exact: true }).first().click();
	await page.waitForTimeout(1500);
	await page.getByRole("tab", { name: "Overview" }).first().click();
	await page.waitForTimeout(1200);
}

const INIT = {
	"jira-import": jiraProject,
	"task-now": jiraProject,
	"tracker-link": jiraProject,
	scheduler: scheduledTasks,
	"ai-accounts": azureOpenAI,
};

/** Builds the shots; `helpers` are capture-desktop.cjs's own. */
function shots({ openSettingsSection }) {
	return {
		// The board with the Jira panel: Jira's own search, quick filters, what each ticket brings.
		"jira-import": async (page) => {
			await page.waitForTimeout(2000);
			await page
				.getByRole("button", { name: "SHOP", exact: false })
				.first()
				.click();
			await page.getByText("SHOP-151").first().waitFor();
			await page.waitForTimeout(1200);
		},
		// A running task: « Right now » at the top of Overview, its linked tickets below.
		"task-now": async (page) => {
			await openRunningTask(page);
			await page
				.getByText("Linked tickets", { exact: true })
				.first()
				.scrollIntoViewIfNeeded();
			await page.waitForTimeout(400);
			await page.evaluate(() => {
				const viewport = document.querySelector(
					'[role="dialog"] [data-radix-scroll-area-viewport]',
				);
				if (viewport) viewport.scrollTop = 0;
			});
			await page.waitForTimeout(600);
		},
		// « Link a ticket »: the key typed, the ticket read before the link.
		"tracker-link": async (page) => {
			// A card that does not run: its tickets can be changed.
			await openRunningTask(page, "Dark mode for the storefront");
			await page.getByRole("button", { name: "Link a ticket" }).first().click();
			await page.waitForTimeout(600);
			await page
				.getByRole("button", { name: "Jira", exact: true })
				.first()
				.click();
			await page.locator("#tracker-link-key").fill("SHOP-151");
			await page.getByRole("button", { name: "Check", exact: true }).click();
			await page
				.getByText("Show the delivery date before payment")
				.first()
				.waitFor();
			await page.waitForTimeout(600);
		},
		scheduler: (page) => openSettingsSection(page, "Scheduling"),
	};
}

module.exports = { INIT, shots };
