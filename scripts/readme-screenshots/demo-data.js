// Demo data for the README screenshots. Runs in the page before the app,
// after preview-init.js, and only replaces what the browser mock returns.
// Everything here is invented: the "acme-storefront" project, its people and
// its numbers.
(() => {
	const now = Date.now();
	const min = 60_000;
	const hour = 60 * min;
	const day = 24 * hour;
	const ago = (ms) => new Date(now - ms);
	const PROJECT = "mock-project-1";
	try {
		localStorage.setItem("usageProvider", "anthropic");
	} catch {
		/* storage unavailable */
	}
	// Visual to Code: one architecture on the canvas (the store persists it
	// under "visual-to-code-canvas", version 2).
	(() => {
		const N = (id, x, y, type, label, framework) => ({
			id,
			position: { x, y },
			type: "editable",
			data: { label, type, framework },
		});
		const E = (id, s, t, label) => ({
			id,
			source: s,
			target: t,
			data: { label },
		});
		const nodes = [
			N("web", 0, 40, "frontend", "Storefront Next.js", "Next.js"),
			N("mob", 0, 300, "mobile", "Shopper app Flutter", "Flutter"),
			N("gw", 360, 170, "gateway", "API Gateway YARP", "YARP"),
			N("api", 720, 40, "backend", "Orders API .NET", "ASP.NET Core"),
			N("auth", 720, 320, "auth", "Identity Entra ID", "Microsoft Entra ID"),
			N("wk", 1440, 170, "worker", "Invoice worker .NET", "Worker Service"),
			N("db", 1080, -80, "database", "Orders PostgreSQL", "PostgreSQL"),
			N("mq", 1080, 170, "messagebroker", "Events RabbitMQ", "RabbitMQ"),
			N("cache", 1080, 420, "cache", "Prices Redis", "Redis"),
		];
		const edges = [
			E("e1", "web", "gw", "HTTPS / REST"),
			E("e2", "mob", "gw", "HTTPS / REST"),
			E("e3", "gw", "api", "reverse proxy"),
			E("e4", "gw", "auth", "OIDC"),
			E("e5", "api", "db", "EF Core"),
			E("e6", "api", "mq", "MassTransit"),
			E("e7", "mq", "wk", "AMQP"),
			E("e8", "api", "cache", "read-through cache"),
		];
		const now = new Date().toISOString();
		const arch = {
			id: "demo-arch",
			name: "acme-storefront",
			diagramType: "architecture",
			nodes,
			edges,
			createdAt: now,
			updatedAt: now,
		};
		try {
			localStorage.setItem(
				"visual-to-code-canvas",
				JSON.stringify({
					state: { architectures: [arch], activeArchitectureId: "demo-arch" },
					version: 2,
				}),
			);
		} catch {}
	})();
	const ok = (data) => async () => ({ success: true, data });

	const sub = (id, title, status, files = []) => ({
		id,
		title,
		description: title,
		status,
		files,
	});

	const tasks = [
		{
			id: "t-01",
			specId: "014-passkeys",
			title: "Sign in with passkeys",
			description:
				"Add WebAuthn passkeys next to email/password, with recovery codes and device management.",
			status: "backlog",
			subtasks: [],
			logs: [],
			metadata: {
				category: "feature",
				priority: "high",
				complexity: "large",
				impact: "high",
				sourceType: "roadmap",
			},
			createdAt: ago(2 * day),
			updatedAt: ago(2 * day),
		},
		{
			id: "t-02",
			specId: "015-dark-mode",
			title: "Dark mode for the storefront",
			description:
				"Theme tokens, a system-aware toggle and persisted preference across sessions.",
			status: "backlog",
			subtasks: [],
			logs: [],
			metadata: {
				category: "ui_ux",
				priority: "medium",
				complexity: "medium",
				impact: "medium",
				sourceType: "ideation",
			},
			createdAt: ago(1 * day),
			updatedAt: ago(1 * day),
		},
		{
			id: "t-03",
			specId: "016-n-plus-one",
			title: "Fix N+1 queries on order history",
			description:
				"Order history issues one query per line item. Batch-load products and cache prices.",
			status: "queue",
			subtasks: [],
			logs: [],
			metadata: {
				category: "performance",
				priority: "high",
				complexity: "small",
				impact: "high",
				sourceType: "insights",
			},
			createdAt: ago(5 * hour),
			updatedAt: ago(5 * hour),
		},
		{
			id: "t-04",
			specId: "017-rate-limit",
			title: "Rate-limit the public API",
			description:
				"Token bucket per API key, 429 with Retry-After, and a usage header on every response.",
			status: "queue",
			subtasks: [],
			logs: [],
			metadata: {
				category: "security",
				priority: "urgent",
				complexity: "medium",
				impact: "high",
				sourceType: "github",
				githubIssueNumber: 482,
			},
			createdAt: ago(3 * hour),
			updatedAt: ago(3 * hour),
		},
		{
			id: "t-05",
			specId: "018-checkout",
			title: "One-page checkout",
			description:
				"Merge shipping, payment and review into a single step with inline validation.",
			status: "in_progress",
			subtasks: [
				sub("s1", "Checkout state machine", "completed", [
					"src/checkout/machine.ts",
				]),
				sub("s2", "Address autocomplete", "completed", [
					"src/checkout/Address.tsx",
				]),
				sub("s3", "Stripe Payment Element", "in_progress", [
					"src/checkout/Payment.tsx",
				]),
				sub("s4", "Order review and confirmation", "pending"),
				sub("s5", "E2E tests", "pending"),
			],
			logs: [
				"[INFO] Planner produced 5 subtasks",
				"[INFO] Coder working on subtask 3/5",
			],
			executionProgress: {
				phase: "coding",
				phaseProgress: 55,
				overallProgress: 52,
			},
			metadata: {
				category: "feature",
				priority: "high",
				complexity: "large",
				impact: "critical",
				sourceType: "roadmap",
			},
			createdAt: ago(9 * hour),
			updatedAt: ago(2 * min),
		},
		{
			id: "t-06",
			specId: "019-search-part1",
			title: "Typo-tolerant product search (1/2): fuzzy index",
			description:
				"Fuzzy matching and synonyms on the catalogue search, with highlighted results.",
			status: "in_progress",
			subtasks: [
				sub("s1", "Search index schema", "completed", ["src/search/index.ts"]),
				sub("s2", "Fuzzy matcher", "in_progress", ["src/search/fuzzy.ts"]),
				sub("s3", "Result highlighting", "pending"),
			],
			logs: ["[INFO] Coder working on subtask 2/3"],
			executionProgress: {
				phase: "coding",
				phaseProgress: 30,
				overallProgress: 38,
			},
			metadata: {
				category: "feature",
				priority: "medium",
				complexity: "medium",
				impact: "high",
				// An automatic split (apps/backend/task_split/): part 1 of 2.
				splitGroup: {
					parent: "019-search",
					title: "Typo-tolerant product search",
					index: 1,
					total: 2,
					name: "fuzzy index",
				},
			},
			createdAt: ago(7 * hour),
			updatedAt: ago(6 * min),
		},
		{
			id: "t-06b",
			specId: "019-search-part2",
			title: "Typo-tolerant product search (2/2): highlighted results",
			description:
				"Highlight the matched terms and show synonyms in the result list.",
			status: "queue",
			subtasks: [],
			logs: [],
			metadata: {
				category: "feature",
				priority: "medium",
				complexity: "small",
				impact: "high",
				splitGroup: {
					parent: "019-search",
					title: "Typo-tolerant product search",
					index: 2,
					total: 2,
					name: "highlighted results",
				},
			},
			createdAt: ago(7 * hour),
			updatedAt: ago(7 * hour),
		},
		{
			id: "t-07",
			specId: "020-csv-export",
			title: "Export reports as CSV",
			description:
				"Let merchants download any report table as CSV, quoting and separators handled.",
			status: "ai_review",
			subtasks: [
				sub("s1", "CSV serializer", "completed", ["src/lib/csv.ts"]),
				sub("s2", "Download action", "completed", [
					"src/reports/ReportTable.tsx",
				]),
			],
			logs: ["[INFO] QA review started"],
			executionProgress: {
				phase: "qa_review",
				phaseProgress: 60,
				overallProgress: 90,
			},
			metadata: {
				category: "feature",
				priority: "medium",
				complexity: "small",
				impact: "medium",
			},
			createdAt: ago(12 * hour),
			updatedAt: ago(10 * min),
		},
		{
			id: "t-08",
			specId: "021-a11y",
			title: "Keyboard navigation in the cart",
			description:
				"Focus order, visible focus rings and ARIA live updates when quantities change.",
			status: "human_review",
			subtasks: [
				sub("s1", "Focus management", "completed"),
				sub("s2", "Live regions", "completed"),
			],
			logs: ["[INFO] QA approved, awaiting human review"],
			executionProgress: {
				phase: "complete",
				phaseProgress: 100,
				overallProgress: 100,
			},
			metadata: {
				category: "ui_ux",
				priority: "medium",
				complexity: "small",
				impact: "medium",
				sourceType: "ideation",
			},
			createdAt: ago(1 * day),
			updatedAt: ago(40 * min),
		},
		{
			id: "t-09",
			specId: "012-invoices",
			title: "PDF invoices by email",
			description:
				"Generate a PDF invoice when an order ships and attach it to the confirmation email.",
			status: "done",
			subtasks: [
				sub("s1", "Invoice template", "completed"),
				sub("s2", "Mailer hook", "completed"),
			],
			logs: ["[INFO] Merged"],
			executionProgress: {
				phase: "complete",
				phaseProgress: 100,
				overallProgress: 100,
			},
			metadata: {
				category: "feature",
				priority: "medium",
				complexity: "medium",
				impact: "medium",
				prUrl: "https://example.com/pr/131",
			},
			createdAt: ago(3 * day),
			updatedAt: ago(1 * day),
		},
		{
			id: "t-10",
			specId: "013-deps",
			title: "Upgrade to React 19",
			description:
				"Bump React, migrate deprecated APIs and fix the three failing snapshot tests.",
			status: "done",
			subtasks: [
				sub("s1", "Dependency bump", "completed"),
				sub("s2", "API migration", "completed"),
			],
			logs: ["[INFO] Merged"],
			executionProgress: {
				phase: "complete",
				phaseProgress: 100,
				overallProgress: 100,
			},
			metadata: {
				category: "infrastructure",
				priority: "low",
				complexity: "medium",
				impact: "medium",
			},
			createdAt: ago(4 * day),
			updatedAt: ago(2 * day),
		},
	].map((t) => ({ projectId: PROJECT, ...t }));

	// --- Agile board: sprints, labels, points, status history -----------------
	// What the list, the timeline and the reports read (docs/architecture/kanban-*.md).
	const midnight = (days) => {
		const d = new Date(now - days * day);
		return d.toISOString().slice(0, 10);
	};
	const SPRINT_ACTIVE = "sp-0000000c";
	const SPRINT_NEXT = "sp-0000000d";
	const sprints = [
		{
			id: SPRINT_ACTIVE,
			name: "Sprint 12",
			state: "active",
			goal: "Checkout and search ready for the sale",
			createdAt: ago(12 * day).toISOString(),
			startDate: midnight(6),
			endDate: midnight(-8),
			startedAt: ago(6 * day).toISOString(),
		},
		{
			id: SPRINT_NEXT,
			name: "Sprint 13",
			state: "planned",
			createdAt: ago(2 * day).toISOString(),
			startDate: midnight(-8),
			endDate: midnight(-22),
		},
		...[
			["sp-0000000b", "Sprint 11", 20, 7, 24],
			["sp-0000000a", "Sprint 10", 34, 21, 19],
			["sp-00000009", "Sprint 9", 48, 35, 22],
		].map(([id, name, start, end, points]) => ({
			id,
			name,
			state: "closed",
			createdAt: ago((start + 2) * day).toISOString(),
			startDate: midnight(start),
			endDate: midnight(end + 1),
			startedAt: ago(start * day).toISOString(),
			closedAt: ago(end * day).toISOString(),
			report: { done: Math.round(points / 4), donePoints: points, carried: 1, carriedPoints: 3, carriedTo: null },
		})),
	];
	const estimate = (points) => ({ complexityScore: points, confidenceLevel: 0.8, riskFactors: [] });
	const move = (from, to, days) => ({ from, to, at: ago(days * day).toISOString(), actor: "agent" });
	// A run of the agents: launched `days` ago, handed to review `minutes` later
	// (the « Règle des temps » measures that time; docs/architecture/task-time-ranges.md).
	const run = (days, minutes, reason = "completed") => [
		move("queue", "in_progress", days),
		{ from: "in_progress", to: "human_review", reason, at: ago(days * day - minutes * min).toISOString(), actor: "agent" },
	];
	// Launched again `minutes` ago, still working.
	const relaunch = (minutes, to = "in_progress") => ({ from: "human_review", to, at: ago(minutes * min).toISOString(), actor: "agent" });
	const agile = {
		"t-01": { labels: ["auth", "security"], sprintId: SPRINT_NEXT, points: 8 },
		"t-02": { labels: ["ui"], points: 5 },
		"t-03": { labels: ["perf", "backend"], sprintId: SPRINT_ACTIVE, points: 3 },
		"t-04": {
			labels: ["api"],
			sprintId: SPRINT_ACTIVE,
			points: 5,
			flag: "Waiting for the gateway's new quota",
		},
		"t-05": { labels: ["checkout"], sprintId: SPRINT_ACTIVE, points: 8, history: [...run(4, 38, "errors"), relaunch(29)] },
		"t-06": { labels: ["search"], sprintId: SPRINT_ACTIVE, points: 5, history: [...run(2, 17, "errors"), relaunch(12)] },
		"t-06b": { labels: ["search"], sprintId: SPRINT_ACTIVE, points: 3 },
		"t-07": {
			labels: ["reports"],
			points: 3,
			history: [...run(5, 21, "errors"), relaunch(35), { from: "in_progress", to: "ai_review", at: ago(9 * min).toISOString(), actor: "agent" }],
		},
		"t-08": {
			labels: ["a11y", "checkout"],
			sprintId: SPRINT_ACTIVE,
			points: 2,
			history: [move("queue", "in_progress", 6), move("in_progress", "human_review", 3)],
		},
		"t-09": {
			labels: ["email"],
			sprintId: SPRINT_ACTIVE,
			points: 5,
			history: [...run(9, 43), move("human_review", "done", 1)],
		},
		"t-10": {
			labels: ["deps"],
			sprintId: SPRINT_ACTIVE,
			points: 3,
			history: [...run(12, 24), move("human_review", "done", 2)],
		},
	};
	for (const task of tasks) {
		const extra = agile[task.id];
		if (!extra) continue;
		task.metadata = {
			...task.metadata,
			labels: extra.labels,
			...(extra.sprintId && { sprintId: extra.sprintId }),
			smartEstimate: estimate(extra.points),
			...(extra.flag && { flagged: true, flaggedReason: extra.flag, flaggedAt: ago(day).toISOString() }),
		};
		task.statusHistory = [move(null, "backlog", 14), ...(extra.history || [])];
	}
	// The backlog « Proposer le sprint » fills Sprint 13 from (docs/architecture/sprint-proposal.md).
	[
		["t-20", "020-apple-pay", "Apple Pay at checkout", "feature", "high", ["checkout", "payments"], 5, ["t-21"], 11],
		["t-21", "021-stripe-webhooks", "Retry failed Stripe webhooks", "feature", "medium", ["payments"], 2, [], 13],
		["t-22", "022-cart-sign-in", "The cart loses its items after sign-in", "bug_fix", "urgent", ["checkout"], 3, [], 3],
		["t-23", "023-payment-audit", "Audit log of payments", "security", "medium", ["payments"], 3, [], 8],
		["t-24", "024-order-history", "Paginate the order history", "performance", "medium", ["account"], 5, [], 6],
		["t-25", "025-german-funnel", "German translation of the checkout", "feature", "low", ["i18n"], 8, [], 20],
		["t-26", "026-wishlist", "Persistent wishlist", "feature", "low", ["account"], 0, [], 2],
	].forEach(([id, specId, title, category, priority, labels, points, blockedBy, age]) => {
		tasks.push({
			projectId: PROJECT,
			id,
			specId,
			title,
			description: title,
			status: "backlog",
			subtasks: [],
			logs: [],
			metadata: {
				category,
				priority,
				labels,
				...(points > 0 && { smartEstimate: estimate(points) }),
				...(blockedBy.length > 0 && { blockedBy }),
			},
			statusHistory: [move(null, "backlog", age)],
			createdAt: ago(age * day),
			updatedAt: ago(age * day),
		});
	});
	// What « Proposer le sprint » answers for Sprint 13 in the preview (main/sprint-proposal/).
	const proposal = {
		sprintId: SPRINT_NEXT,
		capacity: 22,
		committed: 8,
		picks: [
			{ taskId: "t-22", points: 3, reason: "urgent", note: "Urgent bug that blocks paying customers" },
			{ taskId: "t-21", points: 2, reason: "dependency", dependencyOf: "t-20" },
			{ taskId: "t-20", points: 5, reason: "goal", note: "The heart of paying online" },
			{ taskId: "t-23", points: 3, reason: "goal", note: "Payments need a trail before the sale" },
		],
		points: 13,
		below: [
			{ taskId: "t-24", points: 5, total: 26 },
			{ taskId: "t-02", points: 5, total: 26 },
		],
		unestimated: ["t-26"],
		blocked: [],
		goal: "Pay online end to end",
		summary:
			"The urgent cart bug first, since it loses paying customers. Then Apple Pay with the webhook retries it needs, and the payment audit log: together they make paying online complete for the sale. 21 of 22 points.",
		mode: "ai",
		variant: "balanced",
	};

	// Earlier finished work, for the cycle time, the throughput and the flow.
	const DONE_BEFORE = [
		["004-guest-cart", "Keep the guest cart after sign-in", 26, 22],
		["005-sitemap", "Sitemap for product pages", 24, 23],
		["006-coupons", "Stackable coupons", 21, 15],
		["007-webhooks", "Order webhooks for the ERP", 18, 13],
		["008-images", "Responsive product images", 15, 12],
		["009-returns", "Self-service returns", 12, 6],
		["010-vat", "VAT by country at checkout", 10, 8],
		["011-wishlist", "Share a wishlist", 8, 4],
	];
	DONE_BEFORE.forEach(([specId, title, started, finished], index) => {
		tasks.push({
			projectId: PROJECT,
			id: `t-done-${index}`,
			specId,
			title,
			description: title,
			status: "done",
			subtasks: [],
			logs: [],
			metadata: {
				category: "feature",
				priority: "medium",
				labels: [index % 2 ? "checkout" : "catalog"],
				sprintId: finished < 6 ? SPRINT_ACTIVE : finished < 20 ? "sp-0000000b" : "sp-0000000a",
				smartEstimate: estimate([3, 5, 8][index % 3]),
			},
			statusHistory: [
				move(null, "backlog", started + 3),
				...run(started, [21, 43, 60, 19, 46, 57, 24, 35][index]),
				move("human_review", "done", finished),
			],
			createdAt: ago((started + 3) * day),
			updatedAt: ago(finished * day),
		});
	});
	// Two ends without success: the « Échec » and « Abandonnée » columns.
	tasks.push(
		{
			projectId: PROJECT,
			id: "t-11",
			specId: "017-gift-cards",
			title: "Gift cards at checkout",
			description: "Redeem a gift card code on the payment step.",
			status: "human_review",
			reviewReason: "errors",
			subtasks: [],
			logs: [],
			metadata: { category: "feature", priority: "medium", labels: ["checkout"], sprintId: SPRINT_ACTIVE, smartEstimate: estimate(5) },
			statusHistory: [move(null, "backlog", 9), move("queue", "in_progress", 3), move("in_progress", "human_review", 1)],
			createdAt: ago(9 * day),
			updatedAt: ago(day),
		},
		{
			projectId: PROJECT,
			id: "t-12",
			specId: "003-legacy-coupons",
			title: "Port the legacy coupon engine",
			description: "Replaced by the stackable coupons task.",
			status: "backlog",
			subtasks: [],
			logs: [],
			metadata: {
				category: "refactoring",
				priority: "low",
				labels: ["checkout"],
				abandoned: true,
				abandonedAt: ago(5 * day).toISOString(),
				abandonedResolution: "duplicate",
				abandonedReason: "Covered by « Stackable coupons »",
			},
			statusHistory: [move(null, "backlog", 30)],
			createdAt: ago(30 * day),
			updatedAt: ago(5 * day),
		},
	);

	// --- Roadmap -------------------------------------------------------------
	const feat = (
		id,
		title,
		description,
		phaseId,
		status,
		priority,
		complexity,
		impact,
		extra = {},
	) => ({
		id,
		title,
		description,
		rationale: description,
		priority,
		complexity,
		impact,
		phaseId,
		dependencies: [],
		status,
		acceptanceCriteria: [],
		userStories: [],
		...extra,
	});
	const features = [
		feat(
			"f1",
			"One-page checkout",
			"Shipping, payment and review in one step.",
			"p1",
			"in_progress",
			"must",
			"high",
			"high",
			{ linkedSpecId: "018-checkout" },
		),
		feat(
			"f2",
			"PDF invoices",
			"Invoice attached to the shipping email.",
			"p1",
			"done",
			"must",
			"medium",
			"medium",
		),
		feat(
			"f3",
			"Typo-tolerant search",
			"Fuzzy matching and synonyms on the catalogue.",
			"p1",
			"in_progress",
			"should",
			"medium",
			"high",
		),
		feat(
			"f4",
			"Passkeys",
			"Password-less sign-in with WebAuthn.",
			"p2",
			"planned",
			"should",
			"high",
			"high",
		),
		feat(
			"f5",
			"Wishlists",
			"Save items and share a list with a link.",
			"p2",
			"planned",
			"could",
			"low",
			"medium",
			{ votes: 128, source: { provider: "canny" } },
		),
		feat(
			"f6",
			"Rate limiting",
			"Per-key quotas on the public API.",
			"p2",
			"planned",
			"must",
			"medium",
			"high",
		),
		feat(
			"f7",
			"Dark mode",
			"System-aware theme for the storefront.",
			"p2",
			"under_review",
			"could",
			"medium",
			"medium",
			{ votes: 87, source: { provider: "canny" } },
		),
		feat(
			"f8",
			"Subscriptions",
			"Recurring orders with pause and skip.",
			"p3",
			"under_review",
			"should",
			"high",
			"high",
			{ votes: 214, source: { provider: "canny" } },
		),
		feat(
			"f9",
			"Multi-currency",
			"Prices and checkout in 12 currencies.",
			"p3",
			"under_review",
			"could",
			"high",
			"high",
		),
		feat(
			"f10",
			"Merchant mobile app",
			"Orders and stock from the phone.",
			"p3",
			"under_review",
			"could",
			"high",
			"medium",
		),
	];
	const roadmap = {
		id: "rm-1",
		projectId: PROJECT,
		projectName: "acme-storefront",
		version: "1.0",
		vision:
			"The fastest way for independent brands to sell online, from first product to first million.",
		targetAudience: {
			primary: "Independent e-commerce brands",
			secondary: ["Agencies", "Marketplace sellers"],
		},
		phases: [
			{
				id: "p1",
				name: "Foundation",
				description: "Conversion basics",
				order: 1,
				status: "in_progress",
				features: ["f1", "f2", "f3"],
				milestones: [],
			},
			{
				id: "p2",
				name: "Trust & retention",
				description: "Accounts, security and loyalty",
				order: 2,
				status: "planned",
				features: ["f4", "f5", "f6", "f7"],
				milestones: [],
			},
			{
				id: "p3",
				name: "Scale",
				description: "New markets and channels",
				order: 3,
				status: "planned",
				features: ["f8", "f9", "f10"],
				milestones: [],
			},
		],
		features,
		status: "active",
		createdAt: ago(10 * day),
		updatedAt: ago(1 * hour),
	};

	// --- Ideation ------------------------------------------------------------
	const idea = (id, type, title, description, extra) => ({
		id,
		type,
		title,
		description,
		rationale: description,
		status: "draft",
		createdAt: ago(3 * hour),
		...extra,
	});
	const ideation = {
		id: "ide-1",
		projectId: PROJECT,
		config: {
			enabledTypes: [
				"code_improvements",
				"ui_ux_improvements",
				"security_hardening",
				"performance_optimizations",
				"code_quality",
			],
			includeRoadmapContext: true,
			includeKanbanContext: true,
			maxIdeasPerType: 5,
		},
		ideas: [
			idea(
				"i1",
				"security_hardening",
				"Rotate session tokens on privilege change",
				"Session IDs survive a role upgrade, which allows fixation after an admin grants rights.",
				{
					category: "authentication",
					severity: "high",
					affectedFiles: ["src/auth/session.ts"],
					currentRisk: "Session fixation",
					remediation: "Regenerate the session on role change",
				},
			),
			idea(
				"i2",
				"performance_optimizations",
				"Lazy-load product images below the fold",
				"The category page downloads 4.2 MB of images before first paint.",
				{
					category: "network",
					impact: "high",
					affectedAreas: ["CategoryPage"],
					expectedImprovement: "-60% LCP bytes",
					implementation: "loading=lazy + srcset",
					estimatedEffort: "small",
				},
			),
			idea(
				"i3",
				"code_improvements",
				"Reuse the address validator in account settings",
				"Checkout already validates postcodes per country; settings re-implements a weaker copy.",
				{
					buildsUpon: ["Checkout"],
					estimatedEffort: "trivial",
					affectedFiles: ["src/account/Address.tsx"],
					existingPatterns: ["validators/"],
				},
			),
			idea(
				"i4",
				"ui_ux_improvements",
				"Show delivery date before payment",
				"Shoppers abandon when the delivery estimate only appears after payment.",
				{
					category: "usability",
					affectedComponents: ["Checkout"],
					currentState: "Date shown on confirmation",
					proposedChange: "Show it on the shipping step",
					userBenefit: "Fewer abandoned carts",
				},
			),
			idea(
				"i5",
				"code_quality",
				"Split the 1,400-line OrderService",
				"OrderService mixes pricing, tax and fulfilment, which makes every change risky.",
				{
					category: "large_files",
					severity: "major",
					affectedFiles: ["src/orders/OrderService.ts"],
					currentState: "1,412 lines",
					proposedChange: "Extract pricing and tax modules",
					estimatedEffort: "medium",
					breakingChange: false,
				},
			),
			idea(
				"i6",
				"security_hardening",
				"Pin third-party checkout scripts with SRI",
				"Two payment scripts load without integrity hashes.",
				{
					category: "dependencies",
					severity: "medium",
					affectedFiles: ["public/index.html"],
					currentRisk: "Supply-chain injection",
					remediation: "Add integrity attributes",
				},
			),
			idea(
				"i7",
				"performance_optimizations",
				"Cache tax rates per region",
				"Tax rates are fetched on every cart update.",
				{
					category: "caching",
					impact: "medium",
					affectedAreas: ["/api/cart"],
					expectedImprovement: "-180 ms per update",
					implementation: "LRU with 1 h TTL",
					estimatedEffort: "small",
				},
			),
			idea(
				"i8",
				"ui_ux_improvements",
				"Empty cart suggestions",
				"An empty cart is a dead end; suggest recently viewed items.",
				{
					category: "interaction",
					affectedComponents: ["Cart"],
					currentState: "Blank page",
					proposedChange: "Recently viewed carousel",
					userBenefit: "More recovered sessions",
				},
			),
		],
		projectContext: {
			existingFeatures: ["Checkout", "Catalogue"],
			techStack: ["TypeScript", "React", "Node.js", "PostgreSQL"],
			plannedFeatures: ["Passkeys"],
		},
		generatedAt: ago(3 * hour),
		updatedAt: ago(3 * hour),
	};

	// --- Insights ------------------------------------------------------------
	const insightsSession = {
		id: "session-1",
		projectId: PROJECT,
		title: "Why is checkout slow?",
		messages: [
			{
				id: "m1",
				role: "user",
				content: "Checkout feels slow on mobile. Where does the time go?",
				timestamp: ago(32 * min),
			},
			{
				id: "m2",
				role: "assistant",
				timestamp: ago(31 * min),
				toolsUsed: [
					{ name: "Grep", input: "fetchTaxRates", timestamp: ago(31 * min) },
					{
						name: "Read",
						input: "src/cart/useCart.ts",
						timestamp: ago(31 * min),
					},
					{ name: "Read", input: "src/api/cart.ts", timestamp: ago(31 * min) },
				],
				content:
					"Three things stand out on the checkout path:\n\n" +
					"1. **Tax rates are fetched on every cart update** (`src/cart/useCart.ts:48`). Each quantity change triggers `fetchTaxRates()`, about 180 ms on a 4G connection.\n" +
					"2. **The Stripe script blocks rendering**: it is loaded synchronously in `index.html` instead of on the payment step.\n" +
					"3. **Order history runs one query per line item** (`src/api/orders.ts:112`), so returning customers wait longer.\n\n" +
					"Caching tax rates per region is the quickest win. I can turn it into a task.",
				suggestedTask: {
					title: "Cache tax rates per region",
					description:
						"Cache fetchTaxRates() results per region with a 1 h TTL and invalidate on admin change.",
					metadata: {
						category: "performance",
						complexity: "small",
						impact: "high",
					},
				},
			},
		],
		createdAt: ago(32 * min),
		updatedAt: ago(31 * min),
	};
	const insightsSessions = [
		{
			id: "session-1",
			projectId: PROJECT,
			title: "Why is checkout slow?",
			messageCount: 2,
			createdAt: ago(32 * min),
			updatedAt: ago(31 * min),
		},
		{
			id: "session-2",
			projectId: PROJECT,
			title: "How does the order pipeline work?",
			messageCount: 9,
			createdAt: ago(3 * hour),
			updatedAt: ago(3 * hour),
		},
		{
			id: "session-3",
			projectId: PROJECT,
			title: "Security review of auth",
			messageCount: 14,
			createdAt: ago(1 * day),
			updatedAt: ago(1 * day),
		},
		{
			id: "session-4",
			projectId: PROJECT,
			title: "Plan the search rewrite",
			messageCount: 6,
			createdAt: ago(3 * day),
			updatedAt: ago(3 * day),
		},
	];

	// --- Dashboard -----------------------------------------------------------
	const snapshot = {
		tasks_by_status: { completed: 47, in_progress: 5, pending: 16, failed: 2 },
		avg_completion_by_complexity: {
			trivial: 420,
			small: 1080,
			medium: 2460,
			large: 6120,
			complex: 11880,
		},
		qa_first_pass_rate: 87.2,
		qa_avg_score: 8.6,
		total_tokens: 18_420_000,
		tokens_by_provider: {
			anthropic: 11_200_000,
			openai: 4_100_000,
			google: 2_300_000,
			ollama: 820_000,
		},
		total_cost: 142.37,
		cost_by_model: {
			"claude-sonnet": 71.2,
			"claude-opus": 38.9,
			"gpt-5": 21.4,
			"gemini-pro": 10.87,
		},
		merge_auto_count: 39,
		merge_manual_count: 8,
	};

	const projects = [
		{
			id: PROJECT,
			name: "acme-storefront",
			path: "/home/demo/acme-storefront",
			autoBuildPath: "/home/demo/acme-storefront/.workpilot",
		},
		{
			id: "mock-project-2",
			name: "acme-api",
			path: "/home/demo/acme-api",
			autoBuildPath: "/home/demo/acme-api/.workpilot",
		},
	];

	window.__DEMO_OVERRIDES__ = Object.assign(window.__DEMO_OVERRIDES__ || {}, {
		getTasks: async (projectId) => ({
			success: true,
			data: tasks.filter((t) => t.projectId === projectId),
		}),
		getRoadmap: ok(roadmap),
		listSprints: ok(sprints),
		proposeSprint: async () => {
			await new Promise((resolve) => setTimeout(resolve, 600));
			return { success: true, data: proposal };
		},
		// A namespace, not a method: the preview's catch-all answers only methods.
		serverUsage: { notePageVisit: () => undefined },
		getIdeation: ok(ideation),
		getInsightsSession: ok(insightsSession),
		listInsightsSessions: ok(insightsSessions),
		requestUsageUpdate: async () => ({
			success: true,
			data: {
				sessionPercent: 34,
				weeklyPercent: 21,
				profileId: "default",
				profileName: "Work",
				sessionResetTimestamp: new Date(now + 3 * hour).toISOString(),
				weeklyResetTimestamp: new Date(now + 4 * day).toISOString(),
				fetchedAt: new Date(),
				limitType: "session",
				plan: { billing: "subscription", name: "Claude Max 5x" },
				usageWindows: {
					sessionWindowLabel: "5-hour",
					weeklyWindowLabel: "7-day",
				},
			},
		}),
		// Usage breakdown: two Claude accounts, each with the plan its sign-in reports.
		requestAllProfilesUsage: async () => ({
			success: true,
			data: {
				activeProfile: {
					sessionPercent: 34,
					weeklyPercent: 21,
					profileId: "work",
					profileName: "Work",
					fetchedAt: new Date(),
					plan: { billing: "subscription", name: "Claude Max 5x" },
				},
				allProfiles: [
					{
						profileId: "work",
						profileName: "Work",
						profileEmail: "dev@acme.example",
						sessionPercent: 34,
						weeklyPercent: 21,
						isAuthenticated: true,
						isRateLimited: false,
						availabilityScore: 70,
						isActive: true,
						plan: { billing: "subscription", name: "Claude Max 5x" },
					},
					{
						profileId: "personal",
						profileName: "Personal",
						profileEmail: "me@example.com",
						sessionPercent: 8,
						weeklyPercent: 46,
						isAuthenticated: true,
						isRateLimited: false,
						availabilityScore: 60,
						isActive: false,
						plan: { billing: "subscription", name: "Claude Pro" },
					},
				],
				fetchedAt: new Date(),
			},
		}),
		// AI accounts: Claude (two sign-ins), Copilot, OpenAI and Mistral keys,
		// Ollama; failover on. Keys are placeholders, never real values.
		getClaudeProfiles: ok({
			profiles: [
				{
					id: "work",
					name: "Work",
					email: "dev@acme.example",
					isDefault: true,
					isAuthenticated: true,
					createdAt: ago(40 * day),
				},
				{
					id: "personal",
					name: "Personal",
					email: "me@example.com",
					isDefault: false,
					isAuthenticated: true,
					createdAt: ago(12 * day),
				},
			],
			activeProfileId: "work",
		}),
		checkClaudeOAuth: async () => ({ isAuthenticated: true }),
		checkCopilotAuth: async () => ({
			success: true,
			data: { authenticated: true, username: "acme-dev" },
		}),
		getAutoSwitchSettings: ok({
			enabled: true,
			proactiveSwapEnabled: true,
			sessionThreshold: 95,
			weeklyThreshold: 99,
			autoSwitchOnRateLimit: true,
			autoSwitchOnAuthFailure: true,
			usageCheckInterval: 30000,
		}),
		// Code Migration: the analysis answers at once with the planner's plan.
		onCodeMigrationComplete: (callback) => {
			window.__DEMO_MIGRATION_DONE__ = callback;
			return () => {};
		},
		startCodeMigration: (request) => {
			const plan = {
				migration_id: "mig-demo",
				description: request.migrationDescription,
				source: "React 18",
				target: "React 19",
				risk_level: "medium",
				total_steps: 9,
				phases: [
					{
						name: "Prepare",
						steps: ["Upgrade react and react-dom", "Update @types/react"],
					},
					{
						name: "Replace removed APIs",
						steps: [
							"ReactDOM.render → createRoot",
							"String refs → useRef",
							"propTypes → TypeScript types",
						],
					},
					{
						name: "Adopt the new defaults",
						steps: ["ref as a prop instead of forwardRef", "Actions for forms"],
					},
					{ name: "Validate", steps: ["Type-check", "Run the test suite"] },
				],
			};
			setTimeout(
				() =>
					window.__DEMO_MIGRATION_DONE__?.({
						status: "completed",
						migration_description: request.migrationDescription,
						dry_run: true,
						plan,
						execution: { status: "skipped" },
						summary: {
							migration_id: plan.migration_id,
							description: plan.description,
							dry_run: true,
							plan_status: "ready",
							execution_status: "skipped",
							files_modified: 0,
						},
					}),
				300,
			);
		},
		getDashboardSnapshot: async () => ({ success: true, snapshot }),
		// Agent Terminals: no pty in the preview, so the capture writes the
		// session text itself through the output listener kept here.
		createTerminal: async (options) => {
			window.__DEMO_TERMINALS__ = window.__DEMO_TERMINALS__ || [];
			window.__DEMO_TERMINALS__.push(options?.id);
			return { success: true };
		},
		onTerminalOutput: (callback) => {
			window.__DEMO_TERMINAL_OUTPUT__ = callback;
			return () => {};
		},
		__wrap: {
			getSettings: (r) => {
				if (!r?.data) return r;
				const tested = { date: ago(20 * min).toISOString(), success: true };
				return {
					...r,
					data: {
						...r.data,
						selectedProvider: "anthropic",
						// COLOR_SCHEME=light in capture-desktop.cjs: the light theme.
						...(window.__DEMO_THEME__ && { theme: window.__DEMO_THEME__ }),
						globalOpenAIApiKey: "••••••••",
						globalMistralApiKey: "••••••••",
						testResult_anthropic: tested,
						testResult_copilot: tested,
						testResult_openai: tested,
						testResult_mistral: tested,
						testResult_ollama: tested,
					},
				};
			},
			invoke: (r, channel) =>
				channel === "github-copilot:getStatus"
					? { installed: true, authenticated: true, username: "acme-dev" }
					: r,
			getProjects: (r) => {
				if (!r || !Array.isArray(r.data)) return r;
				return {
					...r,
					data: r.data.map((p) => ({
						...p,
						...(projects.find((x) => x.id === p.id) || {}),
					})),
				};
			},
		},
	});
})();
