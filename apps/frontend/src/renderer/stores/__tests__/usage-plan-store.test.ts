/** The plan each provider's usage reports: Claude and Anthropic are one, and a nameless provider is ignored. */
import { beforeEach, describe, expect, it } from "vitest";
import type { UsagePlan } from "@shared/types";
import { useUsagePlanStore } from "../usage-plan-store";

beforeEach(() => useUsagePlanStore.setState({ plans: {} }));

describe("usage plan store", () => {
	it("files Claude's plan under Anthropic and keeps the state when nothing changed", () => {
		const plan = { label: "Max 20x" } as unknown as UsagePlan;
		useUsagePlanStore.getState().setPlan(" Claude ", plan);
		const before = useUsagePlanStore.getState().plans;
		expect(before.anthropic).toBe(plan);
		useUsagePlanStore.getState().setPlan("anthropic", plan);
		expect(useUsagePlanStore.getState().plans).toBe(before);
	});

	it("ignores a plan without a provider", () => {
		useUsagePlanStore.getState().setPlan("", { label: "Plus" } as unknown as UsagePlan);
		expect(useUsagePlanStore.getState().plans).toEqual({});
	});
});
