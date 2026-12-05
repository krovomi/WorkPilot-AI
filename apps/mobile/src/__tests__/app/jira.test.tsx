import { act, fireEvent, screen, waitFor } from "expo-router/testing-library";
import { errorCode } from "../../api/client";
import { filterIssues, importSummary, type JiraIssue } from "../../jira/types";
import { morePages } from "../../project/pages";
import { type Call, fakeServer, openApp, reply, restoreFetch } from "../../../test-support/fake-server";

const READER = ["board.read", "integration.read"];
const MEMBER = [...READER, "task.write"];
const ADMIN = [...MEMBER, "integration.write"];

const CONFIG = {
	configured: true,
	siteUrl: "https://acme.atlassian.net",
	deployment: "cloud",
	projectKey: "SHOP",
	prComment: false,
	statusOnPr: "31",
	statusOnMerge: null,
	siteAllowed: true,
};

const ISSUES: JiraIssue[] = [
	{ id: "SHOP-1", title: "Sign in with SSO", state: "To Do", workItemType: "Story", priority: "High", assignedTo: "Ada", cardId: null },
	{ id: "SHOP-2", title: "Fix the cart total", state: "In Progress", workItemType: "Bug", cardId: null },
	{ id: "SHOP-3", title: "Écran de paiement", state: "Done", workItemType: "Task", cardId: "003-ecran-de-paiement" },
];

afterEach(() => {
	restoreFetch();
	jest.restoreAllMocks();
});

describe("the project's Jira", () => {
	it("is a row of More for whoever reads integrations", () => {
		expect(morePages((p) => READER.includes(p))).toContain("jira");
		expect(morePages((p) => p === "board.read")).not.toContain("jira");
	});

	it("lists the issues, finds one, and imports the chosen ones", async () => {
		const server = fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": { items: ISSUES },
				"POST /api/features/jira/import": {
					results: [
						{ issueKey: "SHOP-1", cardId: "004-sso", created: true },
						{ issueKey: "SHOP-2", error: "JIRA_API_ERROR" },
					],
				},
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("https://acme.atlassian.net")).toBeTruthy();
		expect(screen.getByText("Project SHOP")).toBeTruthy();
		expect(screen.getByText("Jira Cloud")).toBeTruthy();
		// No admin right: no way to change the project's Jira.
		expect(screen.queryByText("Change the project's Jira")).toBeNull();
		expect(await screen.findByText("Sign in with SSO")).toBeTruthy();
		expect(screen.getByText("Story · To Do · High")).toBeTruthy();
		expect(screen.getByText("On the board")).toBeTruthy();
		expect(server.called("POST /api/features/jira/issues")[0].query.get("project_id")).toBe("p1");

		await fireEvent.changeText(screen.getByLabelText("Find an issue"), "cart");
		expect(screen.queryByText("Sign in with SSO")).toBeNull();
		await fireEvent.changeText(screen.getByLabelText("Find an issue"), "nothing like it");
		expect(screen.getByText("No issue matches.")).toBeTruthy();
		await fireEvent.changeText(screen.getByLabelText("Find an issue"), "");

		const importButton = screen.getByRole("button", { name: "Import 0 issues" });
		expect(importButton.props.accessibilityState.disabled).toBe(true);
		await fireEvent.press(screen.getByLabelText("SHOP-1 Sign in with SSO"));
		await fireEvent.press(screen.getByLabelText("SHOP-2 Fix the cart total"));
		await fireEvent.press(screen.getByLabelText("SHOP-2 Fix the cart total"));
		await fireEvent.press(screen.getByLabelText("SHOP-2 Fix the cart total"));
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Import 2 issues" }));
		});
		await waitFor(() => expect(server.called("POST /api/features/jira/import")).toHaveLength(1));
		expect(server.called("POST /api/features/jira/import")[0].body).toEqual({
			issueKeys: ["SHOP-1", "SHOP-2"],
			requireReview: true,
		});
		expect(await screen.findByText("1 card created. 1 issue could not be imported.")).toBeTruthy();
		await waitFor(() => expect(server.called("POST /api/features/jira/issues")).toHaveLength(2));
	});

	it("asks Jira with the words and filters, and loads the next pages", async () => {
		const page = (call: Call) => {
			const body = call.body as { text: string; cursor: string | null };
			if (body.cursor === "p2") return { items: [ISSUES[2]], next: "p3" };
			if (body.cursor === "p3") return { items: [{ ...ISSUES[0], id: "SHOP-9", title: "Last" }], next: null };
			if (body.text === "paiement") return { items: [ISSUES[2]] };
			return {
				items: [
					{
						...ISSUES[0],
						storyPoints: 3,
						epic: { key: "SHOP-100", summary: "Login" },
						sprints: [
							{ id: 1, name: "Sprint 1", state: "closed" },
							{ id: 2, name: "Sprint 2", state: "active" },
						],
					},
					{ ...ISSUES[1], storyPoints: 1, sprints: [{ id: 3, name: "Sprint 3", state: "future" }] },
				],
				next: "p2",
			};
		};
		const server = fakeServer({ "GET /api/features/jira/config": CONFIG, "POST /api/features/jira/issues": page }, MEMBER);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("SHOP-100 · Sprint 2 · 3 points")).toBeTruthy();
		expect(screen.getByText("Sprint 3 · 1 point")).toBeTruthy();
		expect(server.called("POST /api/features/jira/issues")[0].body).toEqual({
			text: "",
			mine: false,
			currentSprint: false,
			openOnly: false,
			maxResults: 50,
			cursor: null,
		});

		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "More issues" }));
		});
		expect(await screen.findByText("Écran de paiement")).toBeTruthy();
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "More issues" }));
		});
		expect(await screen.findByText("Last")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "More issues" })).toBeNull();
		expect(server.called("POST /api/features/jira/issues").map((c) => (c.body as { cursor: string }).cursor)).toEqual([
			null,
			"p2",
			"p3",
		]);

		// The typed words narrow what is loaded, then go to Jira.
		await fireEvent.changeText(screen.getByLabelText("Find an issue"), "paiement");
		expect(screen.queryByText("Sign in with SSO")).toBeNull();
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Search Jira" }));
		});
		await waitFor(() => expect(server.called("POST /api/features/jira/issues")).toHaveLength(4));
		expect(server.called("POST /api/features/jira/issues")[3].body).toMatchObject({ text: "paiement", cursor: null });
		expect(screen.queryByRole("button", { name: "Search Jira" })).toBeNull();
		expect(screen.queryByText("Last")).toBeNull();

		await act(async () => {
			await fireEvent(screen.getByLabelText("My issues"), "valueChange", true);
		});
		await act(async () => {
			await fireEvent(screen.getByLabelText("Current sprint"), "valueChange", true);
		});
		await act(async () => {
			await fireEvent(screen.getByLabelText("Open issues only"), "valueChange", true);
		});
		await waitFor(() =>
			expect(server.called("POST /api/features/jira/issues").at(-1)?.body).toMatchObject({
				text: "paiement",
				mine: true,
				currentSprint: true,
				openOnly: true,
			}),
		);

		await fireEvent.changeText(screen.getByLabelText("Find an issue"), "sso");
		await act(async () => {
			await fireEvent(screen.getByLabelText("Find an issue"), "submitEditing");
		});
		await waitFor(() =>
			expect(server.called("POST /api/features/jira/issues").at(-1)?.body).toMatchObject({ text: "sso" }),
		);
	});

	it("says no issue matches a search that finds none, and shows a page Jira refused", async () => {
		const page = (call: Call) => {
			const body = call.body as { mine: boolean; cursor: string | null };
			if (body.cursor) return reply(502, { detail: { code: "JIRA_UNREACHABLE", message: "no" } });
			return body.mine ? { items: [] } : { items: ISSUES.slice(0, 1), next: "p2" };
		};
		fakeServer({ "GET /api/features/jira/config": CONFIG, "POST /api/features/jira/issues": page }, MEMBER);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("Sign in with SSO")).toBeTruthy();
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "More issues" }));
		});
		expect(await screen.findByText("Jira can't be reached from the server.")).toBeTruthy();
		await act(async () => {
			await fireEvent(screen.getByLabelText("My issues"), "valueChange", true);
		});
		expect(await screen.findByText("No issue matches.")).toBeTruthy();
	});

	it("says when issues were already on the board", async () => {
		fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": { items: ISSUES.slice(0, 1) },
				"POST /api/features/jira/import": { results: [{ issueKey: "SHOP-1", cardId: "001-x", created: false }] },
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		await fireEvent.press(await screen.findByLabelText("SHOP-1 Sign in with SSO"));
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Import 1 issue" }));
		});
		expect(await screen.findByText("0 cards created. 1 issue was already on the board.")).toBeTruthy();
	});

	it("shows an import the server refused", async () => {
		fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": { items: ISSUES.slice(0, 1) },
				"POST /api/features/jira/import": reply(424, { detail: { code: "JIRA_AUTH_FAILED", message: "no" } }),
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		await fireEvent.press(await screen.findByLabelText("SHOP-1 Sign in with SSO"));
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Import 1 issue" }));
		});
		expect(await screen.findByText(/Jira refused your token/)).toBeTruthy();
	});

	it("opens the card of an issue already imported", async () => {
		fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": { items: ISSUES },
				"GET /api/board/cards/003-ecran-de-paiement": reply(404, { detail: "Card not found" }),
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		await fireEvent.press(await screen.findByLabelText("Open the card of SHOP-3"));
		await waitFor(() => expect(screen.queryByLabelText("Open the card of SHOP-3")).toBeNull());
	});

	it("imports at most 20 issues at once", async () => {
		const many: JiraIssue[] = Array.from({ length: 21 }, (_, n) => ({ id: `SHOP-${n + 10}`, title: `Issue ${n}`, cardId: null }));
		fakeServer({ "GET /api/features/jira/config": CONFIG, "POST /api/features/jira/issues": { items: many } }, MEMBER);
		await openApp("/projects/p1/jira");
		await screen.findByText("Issue 0");
		for (const issue of many) await fireEvent.press(screen.getByLabelText(`${issue.id} ${issue.title}`));
		expect(screen.getByRole("button", { name: "Import 20 issues" })).toBeTruthy();
	});

	it("lets a reader browse but not import", async () => {
		fakeServer(
			{ "GET /api/features/jira/config": CONFIG, "POST /api/features/jira/issues": { items: ISSUES.slice(0, 1) } },
			READER,
		);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("Sign in with SSO")).toBeTruthy();
		expect(screen.getByText("Your role does not let you add cards to the board.")).toBeTruthy();
		expect(screen.queryByRole("checkbox")).toBeNull();
	});

	it("asks for the person's own token when the server has none", async () => {
		const tokens: unknown[] = [];
		let saved = false;
		const server = fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": () =>
					saved
						? { items: [] }
						: reply(412, { detail: { code: "JIRA_TOKEN_MISSING", message: "Add your Jira token" } }),
				"PUT /users/me/secrets": (call: Call) => {
					tokens.push(call.body);
					saved = (call.body as { kind: string }).kind === "jira_token";
					return { saved: true };
				},
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("Your Jira token")).toBeTruthy();
		await fireEvent.changeText(screen.getByLabelText("Atlassian e-mail (Jira Cloud, optional)"), " ada@acme.test ");
		await fireEvent.changeText(screen.getByLabelText("Jira token"), " jira-test-0000 ");
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Save my token" }));
		});
		await waitFor(() => expect(tokens).toHaveLength(2));
		expect(tokens).toEqual([
			{ kind: "jira_email", value: "ada@acme.test" },
			{ kind: "jira_token", value: "jira-test-0000" },
		]);
		expect(await screen.findByText("Jira has no issue in this project.")).toBeTruthy();
		expect(server.called("POST /api/features/jira/issues")).toHaveLength(2);
	});

	it("saves only the token when no e-mail is given, and shows a refusal", async () => {
		const server = fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"POST /api/features/jira/issues": reply(412, { detail: { code: "JIRA_TOKEN_MISSING", message: "x" } }),
				"PUT /users/me/secrets": reply(400, { detail: "Invalid secret value" }),
			},
			MEMBER,
		);
		await openApp("/projects/p1/jira");
		await fireEvent.changeText(await screen.findByLabelText("Jira token"), "x");
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Save my token" }));
		});
		expect(await screen.findByText(/Invalid secret value/)).toBeTruthy();
		expect(server.called("PUT /users/me/secrets")).toHaveLength(1);
	});

	it("says when the operator no longer allows the project's Jira", async () => {
		const server = fakeServer({ "GET /api/features/jira/config": { ...CONFIG, siteAllowed: false } }, MEMBER);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText(/This Jira address is not allowed on this server/)).toBeTruthy();
		expect(server.called("POST /api/features/jira/issues")).toHaveLength(0);
	});

	it("tells a member without the right that Jira is not set up", async () => {
		fakeServer({ "GET /api/features/jira/config": { configured: false } }, MEMBER);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText(/Jira is not set up for this project/)).toBeTruthy();
		expect(screen.queryByLabelText("Jira address")).toBeNull();
	});

	it("lets an administrator set up the project's Jira", async () => {
		let config: Record<string, unknown> = { configured: false };
		const server = fakeServer(
			{
				"GET /api/features/jira/config": () => config,
				"PUT /api/features/jira/config": (call: Call) => {
					config = { ...CONFIG, ...(call.body as object), configured: true, siteAllowed: true };
					return config;
				},
				"POST /api/features/jira/issues": { items: [] },
			},
			ADMIN,
		);
		await openApp("/projects/p1/jira");
		const save = await screen.findByRole("button", { name: "Save" });
		expect(save.props.accessibilityState.disabled).toBe(true);
		await fireEvent.changeText(screen.getByLabelText("Jira address"), " https://jira.acme.test ");
		await fireEvent.press(screen.getByRole("radio", { name: "Jira Data Center / Server" }));
		await fireEvent.changeText(screen.getByLabelText("Project key"), " shop ");
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Save" }));
		});
		await waitFor(() => expect(server.called("PUT /api/features/jira/config")).toHaveLength(1));
		expect(server.called("PUT /api/features/jira/config")[0].body).toEqual({
			siteUrl: "https://jira.acme.test",
			deployment: "datacenter",
			projectKey: "shop",
			prComment: true,
			statusOnPr: null,
			statusOnMerge: null,
		});
		expect(await screen.findByText("https://jira.acme.test")).toBeTruthy();
	});

	it("keeps the desktop's write-back choices when an administrator changes the site, or cancels", async () => {
		const server = fakeServer(
			{
				"GET /api/features/jira/config": CONFIG,
				"PUT /api/features/jira/config": reply(409, {
					detail: { code: "JIRA_HOST_NOT_ALLOWED", message: "no" },
				}),
				"POST /api/features/jira/issues": { items: [] },
			},
			ADMIN,
		);
		await openApp("/projects/p1/jira");
		await fireEvent.press(await screen.findByRole("button", { name: "Change the project's Jira" }));
		await fireEvent.changeText(screen.getByLabelText("Project key"), "");
		await act(async () => {
			await fireEvent.press(screen.getByRole("button", { name: "Save" }));
		});
		expect(await screen.findByText(/This Jira address is not allowed/)).toBeTruthy();
		expect(server.called("PUT /api/features/jira/config")[0].body).toMatchObject({
			deployment: "cloud",
			projectKey: null,
			prComment: false,
			statusOnPr: "31",
		});
		await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
		expect(await screen.findByText("Project SHOP")).toBeTruthy();
	});

	it("names a site with no kind as detected from its address", async () => {
		const { deployment: _left, projectKey: _key, ...rest } = CONFIG;
		fakeServer(
			{ "GET /api/features/jira/config": rest, "POST /api/features/jira/issues": { items: [] } },
			READER,
		);
		await openApp("/projects/p1/jira");
		expect(await screen.findByText("Detect from the address")).toBeTruthy();
		expect(screen.queryByText(/^Project /)).toBeNull();
	});
});

describe("Jira helpers", () => {
	it("finds issues by every word of the key or title, accents aside", () => {
		expect(filterIssues(ISSUES, "  ").map((i) => i.id)).toEqual(["SHOP-1", "SHOP-2", "SHOP-3"]);
		expect(filterIssues(ISSUES, "ecran PAIEMENT").map((i) => i.id)).toEqual(["SHOP-3"]);
		expect(filterIssues(ISSUES, "shop-2").map((i) => i.id)).toEqual(["SHOP-2"]);
	});

	it("counts what an import did", () => {
		expect(
			importSummary([
				{ issueKey: "A-1", created: true },
				{ issueKey: "A-2", created: false },
				{ issueKey: "A-3", error: "X" },
			]),
		).toEqual({ created: 1, existing: 1, failed: 1 });
	});

	it("reads only a well-formed code from the server's answer", () => {
		expect(errorCode(JSON.stringify({ detail: { code: "JIRA_AUTH_FAILED" } }))).toBe("JIRA_AUTH_FAILED");
		expect(errorCode(JSON.stringify({ detail: { code: "bad code" } }))).toBeNull();
		expect(errorCode(JSON.stringify({ detail: "text" }))).toBeNull();
		expect(errorCode(JSON.stringify(null))).toBeNull();
		expect(errorCode("not json")).toBeNull();
	});
});
