import { screen, waitFor } from "expo-router/testing-library";
import { AppState } from "react-native";
import type { BoardCard } from "../../api/types";
import { fakeServer, openApp, reply, restoreFetch } from "../../../test-support/fake-server";
import type { CardTimes, TaskTimeEstimate } from "../../time-ranges/types";

function card(id: string, title: string, extra: Partial<BoardCard> = {}): BoardCard {
	return {
		id,
		title,
		column: "human_review",
		kind: null,
		updatedAt: null,
		subtasks: { completed: 0, total: 0 },
		specId: `spec-${id}`,
		claimedBy: null,
		claimedByName: null,
		...extra,
	};
}

const ESTIMATE: TaskTimeEstimate = {
	points: 5,
	agents: {
		range: { low: 20, median: 39, high: 75 },
		source: "measured_project",
		samples: 12,
		reliability: "high",
		review: { low: 10, median: 17, high: 30 },
	},
	mix: { range: { low: 180, median: 255, high: 360 }, source: "factor", samples: 0, reliability: "low" },
	manual: { range: { low: 300, median: 342, high: 390 }, source: "defaults", samples: 0, reliability: "low" },
};

const TIMES: CardTimes = {
	enabled: true,
	hoursPerDay: 7,
	cards: {
		"001-login": { estimate: ESTIMATE, actualMinutes: 42 },
		"002-api": { estimate: null, actualMinutes: 30 },
	},
};

const CARD_PATH = "/api/board/cards/001-login";
const DETAILS = {
	...card("001-login", "Login page"),
	description: "",
	spec: null,
	approval: { approved: true, approvedBy: null, approvedAt: null },
	requireReview: true,
};

beforeEach(() => {
	Object.defineProperty(AppState, "currentState", { value: "active", configurable: true });
});

afterEach(() => {
	restoreFetch();
});

describe("the « Règle des temps » on the phone", () => {
	it("draws a card's ranges on the board, with the agents' real time, and nothing for a card without points", async () => {
		const server = fakeServer({
			"GET /api/board/cards": { cards: [card("001-login", "Login page"), card("002-api", "Fix the API")] },
			"GET /api/board/time-estimates": TIMES,
		});
		await openApp("/projects/p1");
		expect(await screen.findByText("Fix the API")).toBeTruthy();
		const rules = await screen.findAllByLabelText(/^Agents alone 20–75 min, with AI help 3–6 h, without AI 5–6.5 h\./);
		expect(rules).toHaveLength(1);
		expect(rules[0].props.accessibilityLabel).toContain("The agents took 40 min.");
		expect(server.called("GET /api/board/time-estimates")[0].query.get("project_id")).toBe("p1");
	});

	it("shows nothing when the server has no ranges or they are off", async () => {
		fakeServer({
			"GET /api/board/cards": { cards: [card("001-login", "Login page")] },
			"GET /api/board/time-estimates": { ...TIMES, enabled: false },
		});
		await openApp("/projects/p1");
		expect(await screen.findByText("Login page")).toBeTruthy();
		await waitFor(() => expect(screen.queryByTestId("time-rule")).toBeNull());
	});

	it("explains each range, its source and reliability, and the time saved on the card screen", async () => {
		fakeServer({
			"GET /api/board/cards": { cards: [card("001-login", "Login page")] },
			[`GET ${CARD_PATH}`]: DETAILS,
			"GET /projects/p1/specs/spec-001-login/runs": [],
			[`GET ${CARD_PATH}/changes`]: { exists: false, files: [] },
			[`GET ${CARD_PATH}/logs`]: { logs: null },
			[`GET ${CARD_PATH}/steering`]: { messages: [] },
			"GET /api/board/time-estimates": TIMES,
		});
		await openApp("/projects/p1/cards/001-login");
		expect(await screen.findByText("Estimated and actual time")).toBeTruthy();
		expect(screen.getByText("5 pts")).toBeTruthy();
		expect(screen.getByText("Agents alone")).toBeTruthy();
		expect(screen.getByText("20–75 min")).toBeTruthy();
		expect(
			screen.getByText("measured on this project's tasks (12 tasks) · high reliability · + PR review 10–30 min"),
		).toBeTruthy();
		expect(screen.getByText("3–6 h")).toBeTruthy();
		expect(screen.getByText("AI-help factor applied to the scale · low reliability")).toBeTruthy();
		expect(screen.getByText("5–6.5 h")).toBeTruthy();
		expect(screen.getByText("The agents took 40 min.")).toBeTruthy();
		expect(screen.getByText("Time saved ≈ 5 h")).toBeTruthy();
		expect(screen.getByText(/Nothing is counted per person/)).toBeTruthy();
	});

	it("leaves the card screen as it was on a server without the route", async () => {
		fakeServer({
			"GET /api/board/cards": { cards: [card("001-login", "Login page")] },
			[`GET ${CARD_PATH}`]: DETAILS,
			"GET /projects/p1/specs/spec-001-login/runs": [],
			[`GET ${CARD_PATH}/changes`]: { exists: false, files: [] },
			[`GET ${CARD_PATH}/logs`]: { logs: null },
			[`GET ${CARD_PATH}/steering`]: { messages: [] },
			"GET /api/board/time-estimates": reply(404, { detail: "Not Found" }),
		});
		await openApp("/projects/p1/cards/001-login");
		expect(await screen.findByText("Login page")).toBeTruthy();
		await waitFor(() => expect(screen.queryByText("Estimated time")).toBeNull());
		expect(screen.queryByText("Estimated and actual time")).toBeNull();
	});
});
