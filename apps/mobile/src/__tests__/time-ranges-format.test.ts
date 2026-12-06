import i18next, { type TFunction } from "i18next";
import en from "../i18n/en.json";
import fr from "../i18n/fr.json";
import { formatTimeRange, formatWorkDuration, rulePosition, timeGain, workDurationParts } from "../time-ranges/format";

let t: TFunction;
let tFr: TFunction;

beforeAll(async () => {
	const instance = i18next.createInstance();
	await instance.init({ lng: "en", resources: { en: { translation: en }, fr: { translation: fr } } });
	t = instance.getFixedT("en");
	tFr = instance.getFixedT("fr");
});

describe("time ranges, read as on the desktop", () => {
	it("rounds to 5 minutes, half an hour, half a working day", () => {
		expect(workDurationParts(2, 7)).toEqual({ unit: "minutes", minutes: 5 });
		expect(workDurationParts(42, 7)).toEqual({ unit: "minutes", minutes: 40 });
		expect(workDurationParts(90, 7)).toEqual({ unit: "hours", hours: 1.5 });
		expect(workDurationParts(400, 7)).toEqual({ unit: "hours", hours: 6.5 });
		expect(workDurationParts(7 * 60, 7)).toEqual({ unit: "days", days: 1 });
		expect(workDurationParts(10 * 60, 7)).toEqual({ unit: "days", days: 1.5 });
	});

	it("writes the unit once when both ends share it, in the app's language", () => {
		expect(formatTimeRange({ low: 20, median: 39, high: 75 }, 7, t, "en")).toBe("20–75 min");
		expect(formatTimeRange({ low: 360, median: 500, high: 900 }, 7, t, "en")).toBe("6 h – 2 d");
		expect(formatTimeRange({ low: 360, median: 500, high: 900 }, 7, tFr, "fr")).toBe("6 h – 2 j");
		expect(formatTimeRange({ low: 600, median: 700, high: 700 }, 7, tFr, "fr")).toBe("1,5 j");
		expect(formatWorkDuration(100, 7, tFr, "fr")).toBe("1,5 h");
	});

	it("places times on a log ruler from 5 minutes to three weeks", () => {
		expect(rulePosition(1)).toBe(0);
		expect(rulePosition(5)).toBe(0);
		expect(rulePosition(6300)).toBe(100);
		expect(rulePosition(99_999)).toBe(100);
		expect(rulePosition(60)).toBeGreaterThan(30);
		expect(rulePosition(60)).toBeLessThan(40);
	});

	it("measures the gain from the agents' real time once known", () => {
		const estimate = { agents: { range: { low: 1, median: 30, high: 60 } }, manual: { range: { low: 100, median: 300, high: 600 } } };
		expect(timeGain(estimate)).toBe(270);
		expect(timeGain(estimate, 100)).toBe(200);
		expect(timeGain(estimate, 1000)).toBe(0);
	});
});
