/**
 * @vitest-environment jsdom
 *
 * TaskVerify — every section of what the verification loop measured: launch
 * and errors, fix rounds, confirmed states, endpoints, performance, mobile,
 * screenshots, the replayed scenario and the findings, plus the re-run buttons.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import type { Task } from "../../../../shared/types";
import type { VerifyRecord } from "../../../lib/agent-tools-api";

vi.mock("../../../lib/agent-tools-api", () => ({
	fetchVerify: vi.fn(),
	runVerify: vi.fn(),
	verifyScreenshotUrl: (_query: unknown, index: number) => `shot://${index}`,
	verifyTraceUrl: () => "trace://zip",
	verifyMediaUrl: (_query: unknown, kind: string) => `media://${kind}`,
}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}:${JSON.stringify(options)}` : key,
	}),
}));

import { useVerifyStore } from "../../../stores/verify-store";
import { TaskVerify } from "../TaskVerify";

const task = { id: "t1", specId: "001-orders" } as unknown as Task;
const initial = useVerifyStore.getState();

function record(extra: Partial<VerifyRecord> = {}): VerifyRecord {
	return {
		status: "pass",
		reason: "",
		score: null,
		targets: [],
		rounds: [],
		scenario: [],
		confirmations: [],
		endpoints: [],
		perf: [],
		lighthouse: {},
		latency: {},
		mobile: [],
		screenshots: [],
		findings: [],
		...extra,
	};
}

function show(value: VerifyRecord, busy: string | null = null) {
	const run = vi.fn();
	useVerifyStore.setState({
		run,
		byTask: { t1: { data: { record: value, settings: null }, busy } },
	} as never);
	render(<TaskVerify task={task} projectPath="/p" />);
	return run;
}

afterEach(() => useVerifyStore.setState(initial, true));

describe("TaskVerify header", () => {
	it("says nothing ran without a project or a record", () => {
		const { rerender } = render(<TaskVerify task={task} />);
		expect(screen.getByText("tasks:verify.empty")).toBeInTheDocument();
		rerender(<TaskVerify task={task} projectPath="/p" />);
		expect(screen.getByText("tasks:verify.empty")).toBeInTheDocument();
	});

	it("shows the status, score and reason, and re-runs quick or full", () => {
		const run = show(record({ status: "fail", score: 71.6, reason: "toast missing" }));
		expect(screen.getByText("tasks:verify.status.fail")).toBeInTheDocument();
		expect(screen.getByText('tasks:verify.badge.score:{"score":"72"}')).toBeInTheDocument();
		expect(screen.getByText("toast missing")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "tasks:verify.rerunQuick" }));
		fireEvent.click(screen.getByRole("button", { name: "tasks:verify.rerun" }));
		const query = { projectDir: "/p", specId: "001-orders" };
		expect(run.mock.calls).toEqual([
			["t1", query, "low"],
			["t1", query],
		]);
	});

	it("holds both buttons while a run or a comparison is in progress", () => {
		show(record(), "running");
		expect(screen.getByRole("button", { name: "tasks:verify.rerun" })).toBeDisabled();
		expect(document.querySelector(".animate-spin")).not.toBeNull();
	});

	it("holds the buttons without a spinner during a comparison", () => {
		show(record(), "comparing");
		expect(screen.getByRole("button", { name: "tasks:verify.rerunQuick" })).toBeDisabled();
		expect(document.querySelector(".animate-spin")).toBeNull();
	});

	it("says why no browser could be used, only when none was", () => {
		show(record({ browser: { engine: "", reasons: ["no chrome", "no edge"] } }));
		expect(
			screen.getByText('tasks:verify.noBrowser:{"reasons":"no chrome · no edge"}'),
		).toBeInTheDocument();
	});
});

describe("TaskVerify launch and rounds", () => {
	it("lists each target with its launch, window and errors", () => {
		show(
			record({
				targets: [
					{
						name: "web",
						kind: "web-frontend",
						origin: "recipe",
						launch: { status: "ready", command: "pnpm dev" },
						window: { title: "Orders" },
						errors: [
							{ kind: "console", message: "boom", file: "app.ts", line: 3 },
							{ kind: "network", message: "404", file: "api.ts" },
							{ kind: "page", message: "blank" },
						],
					},
					{ name: "api", kind: "backend-api", launch: { status: "reused" }, errors: [] },
					{ name: "desk", kind: "desktop", errors: [] },
					{ name: "cli", kind: "other", launch: { status: "exited" }, errors: [] },
				],
			} as unknown as Partial<VerifyRecord>),
		);
		expect(screen.getByText("tasks:verify.sections.launch")).toBeInTheDocument();
		expect(screen.getByText("tasks:verify.learnedRecipe")).toBeInTheDocument();
		expect(screen.getByText("pnpm dev")).toBeInTheDocument();
		expect(screen.getByText(/Orders/)).toBeInTheDocument();
		expect(screen.getByText("[console] boom — app.ts:3")).toBeInTheDocument();
		expect(screen.getByText("[network] 404 — api.ts:?")).toBeInTheDocument();
		expect(screen.getByText("[page] blank")).toBeInTheDocument();
		expect(screen.getAllByText("tasks:verify.noErrors")).toHaveLength(3);
		expect(
			screen.getByText('tasks:verify.launch.unknown:{"defaultValue":"?"}'),
		).toHaveClass("bg-destructive");
		expect(
			screen.getByText('tasks:verify.launch.exited:{"defaultValue":"exited"}'),
		).toBeInTheDocument();
	});

	it("lists the fix rounds and the confirmed states", () => {
		show(
			record({
				rounds: [
					{ target: "web", round: 1, errors_before: 3, errors_after: 1, note: "fixed import" },
					{ target: "web", round: 2, errors_before: 1 },
				],
				confirmations: [{ state: "Saved toast", evidence: "screenshot 2" }, { state: "List" }],
			} as unknown as Partial<VerifyRecord>),
		);
		expect(screen.getByText('tasks:verify.roundErrors:{"before":3,"after":1}')).toBeInTheDocument();
		expect(screen.getByText('tasks:verify.roundErrors:{"before":1,"after":"?"}')).toBeInTheDocument();
		expect(screen.getByText("fixed import")).toBeInTheDocument();
		expect(screen.getByText("Saved toast")).toBeInTheDocument();
		expect(screen.getByText(/screenshot 2/)).toBeInTheDocument();
		expect(screen.getByText("List")).toBeInTheDocument();
	});
});

describe("TaskVerify endpoints", () => {
	it("shows each call's expectation, answer, payload check and latency", () => {
		show(
			record({
				endpoints: [
					{
						method: "GET",
						path: "/orders",
						ok: true,
						outcome: "called",
						status: 200,
						expected: ["200", "204"],
						schema_ok: true,
						latency_ms: 12.4,
					},
					{
						method: "POST",
						path: "/orders",
						ok: false,
						outcome: "called",
						status: 500,
						schema_ok: false,
						problems: ["500 instead of 201"],
					},
					{ method: "DELETE", path: "/orders/1", ok: false, outcome: "skipped-mutation", note: "kept data" },
					{ method: "GET", path: "/x", ok: false, outcome: "refused" },
				],
				latency: { count: 2, p50_ms: 12, p95_ms: 40 },
			} as unknown as Partial<VerifyRecord>),
		);
		const rows = screen.getAllByRole("row").slice(1);
		expect(within(rows[0]).getByText("200, 204")).toBeInTheDocument();
		expect(within(rows[0]).getByText("tasks:verify.schemaOk")).toBeInTheDocument();
		expect(within(rows[0]).getByText('tasks:verify.ms:{"value":"12"}')).toBeInTheDocument();
		expect(rows[1]).toHaveClass("text-destructive");
		expect(rows[1]).toHaveAttribute("title", "500 instead of 201");
		expect(within(rows[1]).getByText("2xx")).toBeInTheDocument();
		expect(within(rows[1]).getByText("tasks:verify.schemaKo")).toBeInTheDocument();
		expect(rows[2]).toHaveClass("text-muted-foreground");
		expect(rows[2]).toHaveAttribute("title", "kept data");
		expect(
			within(rows[2]).getByText('tasks:verify.outcome.skipped-mutation:{"defaultValue":"skipped-mutation"}'),
		).toBeInTheDocument();
		expect(rows[3]).toHaveAttribute("title", "");
		expect(within(rows[3]).getAllByText("tasks:verify.notMeasured")).toHaveLength(2);
		expect(
			screen.getByText('tasks:verify.latency:{"p50":"12","p95":"40","count":2}'),
		).toBeInTheDocument();
	});
});

describe("TaskVerify older records", () => {
	it("reads a record saved before latency and Lighthouse were measured", () => {
		const old = record({
			endpoints: [{ method: "GET", path: "/", ok: true, outcome: "called", status: 200 }],
			perf: [{ url: "u", engine: "e", measured: true, score: 50, scored_on: [] }],
		} as unknown as Partial<VerifyRecord>) as Partial<VerifyRecord>;
		delete old.latency;
		delete old.lighthouse;
		show(old as VerifyRecord);
		expect(screen.getByText("tasks:verify.sections.endpoints")).toBeInTheDocument();
		expect(screen.getByText("u · e")).toBeInTheDocument();
		expect(screen.queryByText(/tasks:verify.latency/)).not.toBeInTheDocument();
	});
});

describe("TaskVerify performance and mobile", () => {
	it("shows each page's web vitals, what the score rests on and Lighthouse", () => {
		show(
			record({
				perf: [
					{
						url: "http://localhost/",
						engine: "chrome",
						measured: true,
						score: 88,
						lcp_ms: 1200,
						cls: 0.0123,
						tbt_ms: 30,
						fcp_ms: 800,
						scored_on: ["LCP", "CLS"],
					},
					{ url: "http://localhost/slow", engine: "", measured: false, reason: "timeout", scored_on: [] },
				],
				lighthouse: { accessibility: 97 },
			} as unknown as Partial<VerifyRecord>),
		);
		expect(screen.getByText("http://localhost/ · chrome")).toBeInTheDocument();
		expect(screen.getByText("http://localhost/slow · —")).toBeInTheDocument();
		expect(screen.getByText("0.012")).toBeInTheDocument();
		expect(screen.getByText('tasks:verify.ms:{"value":"1200"}')).toBeInTheDocument();
		expect(screen.getByText('tasks:verify.scoredOn:{"metrics":"LCP, CLS"}')).toBeInTheDocument();
		expect(screen.getByText("timeout")).toBeInTheDocument();
		expect(screen.getAllByText("tasks:verify.notMeasured")).toHaveLength(5);
		expect(
			screen.getByText(/tasks:verify.lighthouse.accessibility.*: 97/),
		).toBeInTheDocument();
	});

	it("shows Lighthouse alone, and a measured page without a reason", () => {
		show(
			record({
				perf: [{ url: "u", engine: "e", measured: false, scored_on: [] }],
				lighthouse: { seo: 90 },
			} as unknown as Partial<VerifyRecord>),
		);
		expect(screen.getByText(/tasks:verify.lighthouse.seo/)).toBeInTheDocument();
	});

	it("lists each mobile platform with its device, start time and detail", () => {
		show(
			record({
				mobile: [
					{ platform: "android", status: "verified", device: "Pixel 8", startup_ms: 950, detail: "ok" },
					{ platform: "ios", status: "blocked" },
				],
			} as unknown as Partial<VerifyRecord>),
		);
		const items = within(screen.getByText("tasks:verify.sections.mobile").parentElement as HTMLElement).getAllByRole("listitem");
		expect(items[0]).toHaveTextContent("· Pixel 8");
		expect(items[0]).toHaveTextContent('tasks:verify.startup:{"value":"950"}');
		expect(items[0]).toHaveTextContent("· ok");
		expect(items[1]).toHaveTextContent("ios — tasks:verify.mobileStatus.blocked");
		expect(items[1]).not.toHaveTextContent("·");
	});
});

describe("TaskVerify screenshots, scenario and findings", () => {
	it("shows the captures, the replayed steps and the findings by severity", () => {
		show(
			record({
				screenshots: [
					{ index: 0, label: "home", platform: "web", url: "" },
					{ index: 1, label: "", platform: "web", url: "" },
				],
				scenario: [
					{ action: "goto", url: "/orders" },
					{ action: "click", text: "Save" },
					{ action: "fill", value: "42" },
					{ action: "wait", note: "toast" },
					{ action: "noop" },
				],
				findings: [
					{ severity: "high", message: "crash on save" },
					{ severity: "low", message: "slow list" },
				],
			}),
		);
		expect(screen.getByAltText("home")).toHaveAttribute("src", "shot://0");
		expect(screen.getByAltText("tasks:verify.screenshotAlt")).toHaveAttribute("src", "shot://1");
		for (const text of ["/orders", "Save", "42", "toast"]) {
			expect(screen.getByText(text)).toBeInTheDocument();
		}
		expect(screen.getByText("noop")).toBeInTheDocument();
		expect(screen.getByText("high")).toHaveClass("bg-destructive");
		expect(screen.getByText("low")).not.toHaveClass("bg-destructive");
	});
});
