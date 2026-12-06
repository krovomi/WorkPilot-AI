import { act, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import "../i18n";
import { TimeRule } from "../time-ranges/TimeRule";
import { TimeSection } from "../time-ranges/TimeSection";
import type { CardTimes, TaskTimeEstimate } from "../time-ranges/types";
import { useCardTimes } from "../time-ranges/useCardTimes";

const mockApi = { timeEstimates: jest.fn() };
jest.mock("../auth/session", () => ({ useApi: () => mockApi }));

const ESTIMATE: TaskTimeEstimate = {
	points: 1,
	agents: {
		range: { low: 5, median: 10, high: 20 },
		source: "defaults",
		samples: 0,
		reliability: "low",
		review: { low: 10, median: 17, high: 30 },
	},
	mix: { range: { low: 30, median: 45, high: 60 }, source: "declared", samples: 6, reliability: "medium" },
	manual: { range: { low: 60, median: 85, high: 120 }, source: "jira", samples: 1, reliability: "high" },
};

afterEach(() => {
	jest.clearAllMocks();
});

describe("the ruler", () => {
	it("reads its sentence without a real time until the agents have one", async () => {
		await render(<TimeRule estimate={ESTIMATE} hoursPerDay={7} />);
		const rule = screen.getByTestId("time-rule");
		expect(rule.props.accessibilityLabel).toBe("Agents alone 5–20 min, with AI help 30–60 min, without AI 60 min – 2 h.");
		expect(screen.queryByTestId("time-rule-actual", { includeHiddenElements: true })).toBeNull();
	});

	it("draws no tick for a real time of nothing", async () => {
		await render(<TimeRule estimate={ESTIMATE} hoursPerDay={7} actualMinutes={0} full />);
		expect(screen.queryByTestId("time-rule-actual", { includeHiddenElements: true })).toBeNull();
		expect(screen.getByTestId("time-rule").props.accessibilityLabel).toContain("The agents took 5 min.");
	});
});

describe("the card's « Estimated time »", () => {
	it("shows nothing without ranges", async () => {
		await render(<TimeSection time={undefined} hoursPerDay={7} />);
		expect(screen.queryByText("Estimated time")).toBeNull();
		await render(<TimeSection time={{ estimate: null, actualMinutes: 12 }} hoursPerDay={7} />);
		expect(screen.queryByText("Estimated and actual time")).toBeNull();
	});

	it("expects a gain before the card runs, with each source's tasks", async () => {
		await render(<TimeSection time={{ estimate: ESTIMATE, actualMinutes: null }} hoursPerDay={7} />);
		expect(screen.getByText("Estimated time")).toBeTruthy();
		expect(screen.getByText("1 pt")).toBeTruthy();
		expect(screen.getByText("starting values, no history yet · low reliability · + PR review 10–30 min")).toBeTruthy();
		expect(screen.getByText("time declared by the team (6 tasks) · medium reliability")).toBeTruthy();
		expect(screen.getByText("time logged in Jira (1 task) · high reliability")).toBeTruthy();
		expect(screen.getByText("Expected gain ≈ 75 min")).toBeTruthy();
		expect(screen.queryByText(/The agents took/)).toBeNull();
	});

	it("shows no gain when the agents took longer than a person", async () => {
		await render(<TimeSection time={{ estimate: ESTIMATE, actualMinutes: 300 }} hoursPerDay={7} />);
		expect(screen.getByText("The agents took 5 h.")).toBeTruthy();
		expect(screen.queryByText(/gain|saved/)).toBeNull();
	});
});

describe("reading a project's ranges", () => {
	const TIMES: CardTimes = { enabled: true, hoursPerDay: 7, cards: {} };

	it("keeps nothing from a failed read", async () => {
		mockApi.timeEstimates.mockRejectedValue(new Error("down"));
		const { result } = await renderHook(() => useCardTimes("p1", "001:done"));
		await waitFor(() => expect(mockApi.timeEstimates).toHaveBeenCalledWith("p1"));
		expect(result.current).toBeNull();
	});

	it("drops an answer or a failure that comes after the screen left", async () => {
		let answer: (value: CardTimes) => void = () => undefined;
		let fail: (error: Error) => void = () => undefined;
		mockApi.timeEstimates
			.mockReturnValueOnce(new Promise<CardTimes>((resolve) => (answer = resolve)))
			.mockReturnValueOnce(new Promise<CardTimes>((_, reject) => (fail = reject)));
		const first = await renderHook(() => useCardTimes("p1", "001:done"));
		await first.unmount();
		await act(async () => answer(TIMES));
		expect(first.result.current).toBeNull();
		const second = await renderHook(() => useCardTimes("p1", "001:done"));
		await second.unmount();
		await act(async () => fail(new Error("late")));
		expect(second.result.current).toBeNull();
	});
});
