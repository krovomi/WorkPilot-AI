import { fireEvent, screen, waitFor } from "expo-router/testing-library";
import { Alert, AppState, Linking } from "react-native";
import type { BoardCard, CardDetails } from "../../api/types";
import { saveLockSettings } from "../../auth/lock";
import type { CardTrackerLink, CardTrackerLinks } from "../../tracker-links/types";
import { commentLanguage } from "../../tracker-links/types";
import { type FakeServer, fakeServer, openApp, reply, restoreFetch } from "../../../test-support/fake-server";

const CARD_PATH = "/api/board/cards/007-search";
const LINKS_PATH = `${CARD_PATH}/tracker-links`;

const card: BoardCard = {
	id: "007-search",
	title: "Search the catalogue",
	column: "backlog",
	kind: "feature",
	updatedAt: null,
	subtasks: { completed: 0, total: 0 },
	specId: "spec-7",
	claimedBy: null,
	claimedByName: null,
};

const details = {
	...card,
	description: "Full-text search",
	spec: null,
	approval: { approved: false, approvedBy: null, approvedAt: null },
	requireReview: true,
} as unknown as CardDetails;

function link(extra: Partial<CardTrackerLink> = {}): CardTrackerLink {
	return {
		tracker: "jira",
		key: "SHOP-1",
		label: "SHOP-1",
		url: "https://acme.atlassian.net/browse/SHOP-1",
		title: "Search is slow",
		state: "To Do",
		linkedByHand: true,
		linkedAt: "2026-12-05T19:00:00Z",
		commented: true,
		...extra,
	};
}

const ticket = {
	tracker: "jira",
	key: "SHOP-2",
	label: "SHOP-2",
	url: "https://acme.atlassian.net/browse/SHOP-2",
	title: "Search by SKU",
	state: "In Progress",
	type: "Story",
};

function serve(state: CardTrackerLinks, routes: Record<string, unknown> = {}, permissions = ["board.read", "task.write"]) {
	return fakeServer(
		{
			"GET /api/board/cards": { cards: [card] },
			[`GET ${CARD_PATH}`]: details,
			"GET /projects/p1/specs/spec-7/runs": [],
			[`GET ${CARD_PATH}/changes`]: reply(404, { detail: "no worktree" }),
			[`GET ${CARD_PATH}/logs`]: { logs: null },
			[`GET ${CARD_PATH}/steering`]: { messages: [] },
			[`GET ${LINKS_PATH}`]: () => state,
			...routes,
		},
		permissions,
	);
}

const bodies = (server: FakeServer, route: string) => server.called(route).map((c) => c.body);

beforeEach(async () => {
	Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
	await saveLockSettings({ atLaunch: false, sensitive: false });
});

afterEach(() => {
	restoreFetch();
	jest.restoreAllMocks();
});

describe("a card's linked tickets", () => {
	it("shows the tickets, opens one and unlinks it with its comment", async () => {
		const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
		const alert = jest.spyOn(Alert, "alert").mockImplementation((_t, _b, buttons) => {
			void buttons?.find((b) => b.style === "destructive")?.onPress?.();
		});
		const state: CardTrackerLinks = {
			links: [link(), link({ tracker: "github", key: "42", label: "#42", url: null, title: null, state: null, linkedByHand: false, commented: false })],
			trackers: [],
		};
		const server = serve(state, {
			[`DELETE ${LINKS_PATH}/jira`]: { links: [state.links[1]], commentError: "JIRA_AUTH_FAILED" },
		});
		await openApp("/projects/p1/cards/007-search");
		expect(await screen.findByText("Linked tickets")).toBeTruthy();
		expect(screen.getByText("Jira SHOP-1")).toBeTruthy();
		expect(screen.getByText("Search is slow")).toBeTruthy();
		expect(screen.getByText("To Do")).toBeTruthy();
		expect(screen.getByText("GitHub #42")).toBeTruthy();
		expect(screen.getByText("Imported")).toBeTruthy();
		// Nothing to link to: no button for it.
		expect(screen.queryByRole("button", { name: "Link to a ticket" })).toBeNull();

		await fireEvent.press(screen.getByRole("button", { name: "Open SHOP-1" }));
		expect(open).toHaveBeenCalledWith("https://acme.atlassian.net/browse/SHOP-1");

		await fireEvent.press(screen.getAllByRole("button", { name: "Unlink" })[0]);
		expect(alert).toHaveBeenCalledWith(
			"Unlink SHOP-1?",
			"The task no longer names this ticket, and the comment written on it is removed.",
			expect.any(Array),
		);
		await waitFor(() => expect(screen.queryByText("Jira SHOP-1")).toBeNull());
		expect(
			screen.getByText(/the comment on the ticket could not be written or removed: Jira refused your token/),
		).toBeTruthy();
		expect(server.called(`DELETE ${LINKS_PATH}/jira`)).toHaveLength(1);
	});

	it("reads a ticket before linking it, and links it without a comment", async () => {
		const state: CardTrackerLinks = { links: [link()], trackers: ["jira"] };
		const server = serve(state, {
			"POST /api/board/tracker-links/jira/lookup": { ticket, cardId: "009-other" },
			[`PUT ${LINKS_PATH}/jira`]: {
				links: [link({ key: "SHOP-2", label: "SHOP-2", title: "Search by SKU", commented: false })],
				commentError: "SOMETHING_NEW",
			},
		});
		await openApp("/projects/p1/cards/007-search");
		await fireEvent.press(await screen.findByRole("button", { name: "Link to a ticket" }));
		expect(screen.getByText("The task is linked to SHOP-1: linking another ticket replaces it.")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Read the ticket" })).toBeDisabled();
		await fireEvent.changeText(screen.getByLabelText("Ticket key"), " shop-2 ");
		await fireEvent.press(screen.getByRole("button", { name: "Read the ticket" }));
		expect(await screen.findByText("Search by SKU")).toBeTruthy();
		expect(screen.getByText("In Progress")).toBeTruthy();
		expect(screen.getByText("Task 009-other is already linked to this ticket.")).toBeTruthy();
		expect(bodies(server, "POST /api/board/tracker-links/jira/lookup")).toEqual([{ key: "shop-2" }]);

		await fireEvent(screen.getByLabelText("Write a comment on the ticket naming this task"), "valueChange", false);
		await fireEvent.press(screen.getByRole("button", { name: "Link SHOP-2" }));
		await waitFor(() => expect(bodies(server, `PUT ${LINKS_PATH}/jira`)).toEqual([{ key: "SHOP-2", comment: false, language: "en" }]));
		expect(await screen.findByText("Jira SHOP-2")).toBeTruthy();
		expect(screen.getByText(/could not be written or removed: SOMETHING_NEW/)).toBeTruthy();
		expect(screen.queryByLabelText("Ticket key")).toBeNull();
	});

	it("chooses the tracker, says why a ticket cannot be read, and cancels", async () => {
		const state: CardTrackerLinks = { links: [], trackers: ["jira", "github"] };
		const server = serve(state, {
			"POST /api/board/tracker-links/github/lookup": reply(422, {
				detail: { code: "TRACKER_INVALID_KEY", message: "x" },
			}),
			"POST /api/board/tracker-links/jira/lookup": { ticket: { ...ticket, state: null }, cardId: "007-search" },
		});
		await openApp("/projects/p1/cards/007-search");
		expect(await screen.findByText("No ticket linked to this task.")).toBeTruthy();
		await fireEvent.press(screen.getByRole("button", { name: "Link to a ticket" }));
		expect(screen.getByPlaceholderText("WP-12 or the ticket's address")).toBeTruthy();
		await fireEvent.changeText(screen.getByLabelText("Ticket key"), "SHOP-2");
		await fireEvent.press(screen.getByRole("button", { name: "Read the ticket" }));
		expect(await screen.findByText("Search by SKU")).toBeTruthy();
		// Its own card is no other card.
		expect(screen.queryByText(/already linked/)).toBeNull();

		await fireEvent.press(screen.getByRole("radio", { name: "GitHub" }));
		expect(screen.queryByText("Search by SKU")).toBeNull();
		// A forge's issue is a number.
		expect(screen.getByPlaceholderText("42, #42 or the issue's address")).toBeTruthy();
		await fireEvent.press(screen.getByRole("button", { name: "Read the ticket" }));
		expect(await screen.findByText("This is not a ticket key of this tracker.")).toBeTruthy();
		expect(server.called("POST /api/board/tracker-links/github/lookup")).toHaveLength(1);

		await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByLabelText("Ticket key")).toBeNull();
		expect(screen.getByRole("button", { name: "Link to a ticket" })).toBeTruthy();
	});

	it("links and unlinks without a word when the comment went well", async () => {
		jest.spyOn(Alert, "alert").mockImplementation((_t, _b, buttons) => {
			void buttons?.find((b) => b.style === "destructive")?.onPress?.();
		});
		const linked = link({ key: "SHOP-2", label: "SHOP-2", title: "Search by SKU" });
		const server = serve(
			{ links: [], trackers: ["jira"] },
			{
				"POST /api/board/tracker-links/jira/lookup": { ticket, cardId: null },
				[`PUT ${LINKS_PATH}/jira`]: { links: [linked] },
				[`DELETE ${LINKS_PATH}/jira`]: { links: [] },
			},
		);
		await openApp("/projects/p1/cards/007-search");
		await fireEvent.press(await screen.findByRole("button", { name: "Link to a ticket" }));
		await fireEvent.changeText(screen.getByLabelText("Ticket key"), "SHOP-2");
		await fireEvent.press(screen.getByRole("button", { name: "Read the ticket" }));
		await fireEvent.press(await screen.findByRole("button", { name: "Link SHOP-2" }));
		expect(await screen.findByText("Jira SHOP-2")).toBeTruthy();
		expect(bodies(server, `PUT ${LINKS_PATH}/jira`)).toEqual([{ key: "SHOP-2", comment: true, language: "en" }]);
		await fireEvent.press(screen.getByRole("button", { name: "Unlink" }));
		expect(await screen.findByText("No ticket linked to this task.")).toBeTruthy();
		expect(screen.queryByText(/could not be written/)).toBeNull();
	});

	it("says why an unlink failed, and keeps the ticket", async () => {
		jest.spyOn(Alert, "alert").mockImplementation((_t, body, buttons) => {
			expect(body).toBe("The task no longer names this ticket.");
			void buttons?.find((b) => b.style === "destructive")?.onPress?.();
		});
		serve(
			{ links: [link({ commented: false })], trackers: [] },
			{ [`DELETE ${LINKS_PATH}/jira`]: reply(409, { detail: { code: "TRACKER_NOT_LINKED", message: "x" } }) },
		);
		await openApp("/projects/p1/cards/007-search");
		await fireEvent.press(await screen.findByRole("button", { name: "Unlink" }));
		expect(await screen.findByText(/not linked to a ticket of this tracker any more/)).toBeTruthy();
		expect(screen.getByText("Jira SHOP-1")).toBeTruthy();
	});

	it("shows a reader the tickets without changing them, and nothing without one", async () => {
		serve({ links: [link()], trackers: ["jira"] }, {}, ["board.read"]);
		await openApp("/projects/p1/cards/007-search");
		expect(await screen.findByText("Jira SHOP-1")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "Unlink" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Link to a ticket" })).toBeNull();
		restoreFetch();

		serve({ links: [], trackers: [] });
		await openApp("/projects/p1/cards/007-search");
		expect(await screen.findByText("Full-text search")).toBeTruthy();
		expect(screen.queryByText("Linked tickets")).toBeNull();
	});
});

describe("the comment's language", () => {
	it("is French for a French app, English otherwise", () => {
		expect(commentLanguage("fr-FR")).toBe("fr");
		expect(commentLanguage("fr")).toBe("fr");
		expect(commentLanguage("de")).toBe("en");
	});
});
