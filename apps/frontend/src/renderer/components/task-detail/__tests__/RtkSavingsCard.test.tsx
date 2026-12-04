/**
 * @vitest-environment jsdom
 */
/**
 * La carte rtk du détail de tâche : absente tant que rtk n'est pas installé,
 * puis ce qui a été économisé et ce qui manque, commande à taper comprise.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { RtkStatus } from "../../../lib/agent-tools-api";
import { useRtkStore } from "../../../stores/rtk-store";
import { RtkSavingsCard } from "../RtkSavingsCard";

const initial = useRtkStore.getState();

function status(overrides: {
	readiness?: Partial<RtkStatus["readiness"]>;
	savings?: Partial<RtkStatus["savings"]>;
}): RtkStatus {
	return {
		readiness: {
			installed: true,
			enabled: true,
			version: "0.9.1",
			binary: "/usr/bin/rtk",
			state: "active",
			checks: [{ name: "install", ok: true, detail: "", remedy: "" }],
			...overrides.readiness,
		},
		savings: {
			available: true,
			commands: 12,
			inputBytes: 40000,
			outputBytes: 10000,
			savedBytes: 30000,
			savedTokens: 7500,
			averagePct: 75,
			reason: "",
			...overrides.savings,
		},
	};
}

let load: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;

beforeEach(() => {
	load = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
	useRtkStore.setState({ load });
});
afterEach(() => useRtkStore.setState(initial, true));

describe("RtkSavingsCard", () => {
	it("stays out of the way when rtk is not installed, but still asks", () => {
		useRtkStore.setState({
			status: status({ readiness: { installed: false } }),
		});
		const { container } = render(<RtkSavingsCard projectPath="/work/app" />);

		expect(container).toBeEmptyDOMElement();
		expect(load).toHaveBeenCalledWith("/work/app");
	});

	it("shows nothing before the first answer", () => {
		useRtkStore.setState({ status: null });
		const { container } = render(<RtkSavingsCard />);
		expect(container).toBeEmptyDOMElement();
	});

	it("sums up what was saved and the details on demand", () => {
		useRtkStore.setState({ status: status({}) });
		render(<RtkSavingsCard projectPath="/work/app" />);

		expect(screen.getByText("active")).toBeInTheDocument();
		expect(screen.getByText("0.9.1")).toBeInTheDocument();
		expect(
			screen.getByText(/12 commands condensed, 75% smaller on average/),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(load).toHaveBeenLastCalledWith("/work/app", true);

		const toggle = screen.getByRole("button", { name: "Details" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(toggle);

		expect(screen.getByText("rtk binary")).toBeInTheDocument();
		expect(screen.getByText(/bytes of output became/)).toBeInTheDocument();
		expect(
			screen.getByText("Everything rtk needs is in place."),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Hide" }));
		expect(screen.queryByText("rtk binary")).not.toBeInTheDocument();
	});

	it("lists what is missing, with the command to type", () => {
		useRtkStore.setState({
			status: status({
				readiness: {
					state: "degraded",
					version: "",
					checks: [
						{ name: "install", ok: true, detail: "found on PATH", remedy: "" },
						{
							name: "terminal-hook",
							ok: false,
							detail: "",
							remedy: "rtk init -g",
						},
						{ name: "custom-check", ok: false, detail: "odd", remedy: "" },
					],
				},
				savings: { commands: 0 },
			}),
		});
		render(<RtkSavingsCard />);

		expect(screen.getByText("partial")).toBeInTheDocument();
		expect(
			screen.getByText("No command has gone through rtk on this project yet."),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Details" }));
		expect(screen.getByText("your own terminals")).toBeInTheDocument();
		expect(screen.getByText("rtk init -g")).toBeInTheDocument();
		expect(screen.getByText(/found on PATH/)).toBeInTheDocument();
		// A check the app has no label for keeps its own name.
		expect(screen.getByText("custom-check")).toBeInTheDocument();
		expect(screen.queryByText("What was measured")).not.toBeInTheDocument();
		expect(
			screen.queryByText("Everything rtk needs is in place."),
		).not.toBeInTheDocument();
	});

	it("says nothing was measured when rtk has no figures", () => {
		useRtkStore.setState({
			status: status({ savings: { available: false } }),
		});
		render(<RtkSavingsCard />);
		expect(
			screen.getByText("No command has gone through rtk on this project yet."),
		).toBeInTheDocument();
	});
});
