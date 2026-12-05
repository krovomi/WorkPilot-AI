/**
 * The browser preview's Phase 3-5 stubs: every call answers « not here »
 * with the feature's name, never a fake success.
 */
import { describe, expect, it } from "vitest";
import { phase35Mock } from "../phase35-mock";

describe("phase35Mock", () => {
	it("refuses every feature call with its name, outside Electron", async () => {
		const calls = Object.entries(phase35Mock).filter(
			([name]) => !name.startsWith("on") && name !== "cancelGenTests" && name !== "pairAskAi",
		);
		expect(calls.length).toBeGreaterThan(30);
		for (const [name, call] of calls) {
			const result = await (call as () => Promise<{ success: boolean; error: string }>)();
			expect(result.success, name).toBe(false);
			expect(result.error, name).toMatch(/is only available in the Electron app/);
		}
		expect((await phase35Mock.scoreLongevity({} as never)).error).toMatch(/^Longevity scoring /);
	});

	it("cancels nothing, asks no AI and subscribes to nothing", async () => {
		expect(await phase35Mock.cancelGenTests()).toBe(false);
		expect(await phase35Mock.pairAskAi({} as never, {} as never)).toEqual({ success: false, error: "unavailable" });
		const off = phase35Mock.onPairOpEvent(() => undefined);
		expect(off()).toBeUndefined();
		expect(phase35Mock.onPairStreamError(() => undefined)()).toBeUndefined();
	});
});
