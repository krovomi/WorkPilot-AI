/**
 * The fragility map: the riskiest files first, at most `maxItems`, each with
 * its risk as a coloured bar and its complexity, churn and coverage written
 * in the app's language.
 */
import type { FragilityReport } from "@shared/types/self-healing";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import i18n from "../../../shared/i18n";
import { FragilityChart } from "./FragilityChart";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`selfHealing:${key}`, options);

const report = (file_path: string, risk_score: number): FragilityReport => ({
	file_path,
	risk_score,
	cyclomatic_complexity: 12.4,
	git_churn_count: 7,
	test_coverage_percent: 33.3,
	suggested_tests: [],
});

const row = (fileName: string) => screen.getByText(fileName).closest(".rounded.p-2") as HTMLElement;
const bar = (fileName: string) => row(fileName).querySelector(".h-1\\.5.rounded-full.transition-all") as HTMLElement;

beforeEach(async () => {
	await i18n.changeLanguage("en");
});

describe("FragilityChart", () => {
	it("says there is nothing to show yet", () => {
		render(<FragilityChart reports={[]} />);
		expect(screen.getByText(tr("noFragilityData"))).toBeInTheDocument();
	});

	it("colours each file by its risk and caps the bar at 100 %", () => {
		render(
			<FragilityChart
				reports={[
					report("src/core/client.ts", 120),
					report("src/api/orders.ts", 65),
					report("src/ui/cart.tsx", 45),
					report("README.md", 10),
				]}
			/>,
		);
		expect(screen.getByText(tr("fragilityRiskMap"))).toBeInTheDocument();
		expect(row("client.ts")).toHaveClass("bg-destructive/10");
		expect(bar("client.ts")).toHaveClass("bg-destructive");
		expect(bar("client.ts").style.width).toBe("100%");
		expect(row("orders.ts")).toHaveClass("bg-orange-500/10");
		expect(bar("orders.ts")).toHaveClass("bg-orange-500");
		expect(row("cart.tsx")).toHaveClass("bg-warning/10");
		expect(bar("cart.tsx")).toHaveClass("bg-warning");
		expect(row("README.md")).toHaveClass("bg-info/10");
		expect(bar("README.md")).toHaveClass("bg-info");
		expect(bar("README.md").style.width).toBe("10%");
		// A file at the root has no folder line.
		expect(screen.getByText("src/core/")).toBeInTheDocument();
		expect(row("README.md").textContent).not.toContain("/");
	});

	it("writes the figures in the app's language", async () => {
		await i18n.changeLanguage("fr");
		render(<FragilityChart reports={[report("src/core/client.ts", 81.6)]} />);
		const line = row("client.ts");
		expect(line).toHaveTextContent(tr("fragilityMetrics.risk", { value: "82" }));
		expect(line).toHaveTextContent(tr("fragilityMetrics.complexity", { value: "12" }));
		expect(line).toHaveTextContent(tr("fragilityMetrics.churn", { value: 7 }));
		expect(line).toHaveTextContent(tr("fragilityMetrics.coverage", { value: "33" }));
		expect(tr("fragilityMetrics.coverage", { value: "33" })).toBe("Couverture : 33 %");
	});

	it("keeps only the first files asked for", () => {
		const many = Array.from({ length: 20 }, (_, i) => report(`src/f${i}.ts`, 50));
		const { rerender } = render(<FragilityChart reports={many} />);
		expect(screen.getAllByText(/^f\d+\.ts$/)).toHaveLength(15);
		rerender(<FragilityChart reports={many} maxItems={3} />);
		expect(screen.getAllByText(/^f\d+\.ts$/)).toHaveLength(3);
	});

	it("names a path that ends with a slash by the whole path", () => {
		render(<FragilityChart reports={[report("generated/", 50)]} />);
		expect(screen.getByText("generated/", { selector: ".text-foreground" })).toBeInTheDocument();
	});
});
