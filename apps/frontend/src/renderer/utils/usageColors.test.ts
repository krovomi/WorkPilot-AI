/**
 * Usage colours: green under 71 %, yellow from 71 %, orange from 91 % and red
 * from 95 %, the same for the text, the bar gradient and the badge.
 */
import { describe, expect, it } from "vitest";
import { getBadgeColorClasses, getColorClass, getGradientClass } from "./usageColors";

describe("usage colours", () => {
	it.each([
		[10, "text-success", "from-green-500", "text-success"],
		[71, "text-warning", "from-yellow-500", "text-warning"],
		[91, "text-orange-500", "from-orange-500", "text-orange-500"],
		[95, "text-destructive", "from-red-500", "text-destructive"],
	])("at %i %%", (percent, text, gradient, badge) => {
		expect(getColorClass(percent)).toBe(text);
		expect(getGradientClass(percent)).toContain(gradient);
		expect(getBadgeColorClasses(percent).startsWith(badge)).toBe(true);
	});
});
