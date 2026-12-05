/**
 * @vitest-environment jsdom
 */
/** The icon and badge colour of each conflict severity, unknown ones included. */

import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { getSeverityIcon, getSeverityVariant } from "../utils";

const iconClass = (severity: string) =>
	render(getSeverityIcon(severity)).container.querySelector("svg")?.getAttribute("class");

describe("conflict severity", () => {
	it("gives each level its icon colour", () => {
		expect(iconClass("none")).toContain("text-success");
		expect(iconClass("low")).toContain("text-success");
		expect(iconClass("medium")).toContain("text-warning");
		expect(iconClass("high")).toContain("text-destructive");
		expect(iconClass("critical")).toContain("text-destructive");
		expect(iconClass("other")).toContain("text-muted-foreground");
	});

	it("gives each level its badge colour", () => {
		expect(getSeverityVariant("none")).toBe("bg-success/10 text-success");
		expect(getSeverityVariant("low")).toBe("bg-success/10 text-success");
		expect(getSeverityVariant("medium")).toBe("bg-warning/10 text-warning");
		expect(getSeverityVariant("high")).toBe("bg-destructive/10 text-destructive");
		expect(getSeverityVariant("critical")).toBe("bg-destructive/10 text-destructive");
		expect(getSeverityVariant("other")).toBe("bg-muted text-muted-foreground");
	});
});
