/**
 * @vitest-environment jsdom
 */
/**
 * Le journal d'une tâche, au-delà de la recherche et du défilement : le moteur
 * de chaque phase (fournisseur, modèle, effort) et ce qui se passe quand on le
 * change, la bascule à chaud, la relance d'une phase, la comparaison de deux
 * modèles, les groupes par modèle, les modèles locaux à télécharger, et le
 * journal brut des anciennes tâches.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ComponentProps, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task, TaskLogEntry, TaskLogs as TaskLogsType } from "../../../../shared/types";
import { useDownloadStore } from "../../../stores/download-store";
import { useSettingsStore } from "../../../stores/settings-store";
import { pick, selects } from "../../settings/__tests__/select-stub";
import { TaskLogs } from "../TaskLogs";

const h = vi.hoisted(() => ({
	toast: vi.fn(),
	persistUpdateTask: vi.fn(),
	catalog: vi.fn(),
	download: vi.fn(),
	cancel: vi.fn(),
	getStaticProviders: vi.fn(),
	downloadOptions: { current: null as null | { onDownloaded?: (model: string) => void } },
}));

vi.mock("../../ui/select", () => import("../../settings/__tests__/select-stub"));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock("../../../stores/task-store", () => ({ persistUpdateTask: h.persistUpdateTask }));
vi.mock("../../../hooks/useProviderModelCatalog", () => ({
	useProviderModelCatalog: (provider: string) => h.catalog(provider),
}));
vi.mock("../../../hooks/useOllamaModelDownload", () => ({
	useOllamaModelDownload: (options: { onDownloaded?: (model: string) => void }) => {
		h.downloadOptions.current = options;
		return { download: h.download, cancel: h.cancel };
	},
}));
vi.mock("../../../../shared/utils/providers", () => ({
	getStaticProviders: h.getStaticProviders,
}));
vi.mock("../OfficialModelSearch", () => ({
	OfficialModelSearch: ({
		onSelect,
		onClose,
	}: {
		onSelect: (value: string) => void;
		onClose: () => void;
	}) => (
		<div data-testid="official-search">
			<button type="button" onClick={() => onSelect("qwen3:14b")}>
				pick qwen3:14b
			</button>
			<button type="button" onClick={onClose}>
				close search
			</button>
		</div>
	),
}));
vi.mock("../ModelDownloadChip", () => ({
	ModelDownloadChip: (props: {
		model: string;
		installed: boolean | undefined;
		download?: { status: string };
		onDownload: () => void;
		onCancel: () => void;
		onDismiss: () => void;
	}) => (
		<div data-testid="chip">
			{`${props.model}|${String(props.installed)}|${props.download?.status ?? "-"}`}
			<button type="button" onClick={props.onDownload}>
				chip download
			</button>
			<button type="button" onClick={props.onCancel}>
				chip cancel
			</button>
			<button type="button" onClick={props.onDismiss}>
				chip dismiss
			</button>
		</div>
	),
}));

const CLAUDE_MODELS = [
	{ value: "claude-sonnet-4-5", label: "Sonnet 4.5" },
	{ value: "claude-opus-4-8", label: "Opus 4.8" },
];
const LOCAL_MODELS = [
	{ value: "qwen3:8b", label: "Qwen3 8B", installed: false, param_b: 8 },
	{ value: "llama3.3", label: "Llama 3.3", installed: true },
	{ value: "mistral-small", label: "Mistral Small", param_b: 24 },
	{ value: "custom", label: "Custom" },
];

const PHASES = ["planning", "coding", "validation"] as const;
type Phase = (typeof PHASES)[number];

let clock = 0;
function entry(content: string, extra: Partial<TaskLogEntry> = {}): TaskLogEntry {
	clock += 1;
	return {
		timestamp: new Date(Date.UTC(2026, 11, 4, 10, 0, clock)).toISOString(),
		type: "text",
		content,
		phase: "planning",
		...extra,
	} as TaskLogEntry;
}

function logs(
	phases: Partial<Record<Phase, { status?: string; entries?: TaskLogEntry[] }>> = {},
): TaskLogsType {
	const out: Record<string, unknown> = {};
	for (const phase of PHASES) {
		out[phase] = {
			status: phases[phase]?.status ?? "pending",
			entries: phases[phase]?.entries ?? [],
		};
	}
	return { phases: out } as unknown as TaskLogsType;
}

const task = {
	id: "t1",
	metadata: { provider: "anthropic" },
	subtasks: [{ id: "1.1", title: "" }, { id: "", title: "no id" }],
} as unknown as Task;

type Props = ComponentProps<typeof TaskLogs>;

function renderLogs(props: Partial<Props> = {}) {
	const containerRef = createRef<HTMLDivElement>();
	const all: Props = {
		task,
		phaseLogs: logs(),
		isLoadingLogs: false,
		expandedPhases: new Set(PHASES),
		isStuck: false,
		logsEndRef: createRef<HTMLDivElement>(),
		logsContainerRef: containerRef,
		onLogsScroll: vi.fn(),
		onTogglePhase: vi.fn(),
		...props,
	};
	const utils = render(<TaskLogs {...all} />);
	return {
		...utils,
		props: all,
		rerenderWith: (next: Partial<Props>) => utils.rerender(<TaskLogs {...all} {...next} />),
	};
}

function section(phase: Phase): HTMLElement {
	return document.querySelector(`[data-phase-section="${phase}"]`) as HTMLElement;
}

/** The provider, model and effort selects of a phase. */
function engine(phase: Phase) {
	const [provider, model, thinking] = selects(section(phase));
	return { provider, model, thinking };
}

function options(select: Element): string[] {
	return Array.from(select.querySelectorAll("button[data-option]")).map(
		(b) => b.getAttribute("data-option") as string,
	);
}

const api = globalThis.electronAPI as unknown as Record<string, unknown>;
const initialSettings = useSettingsStore.getState();
const initialDownloads = useDownloadStore.getState();

beforeEach(() => {
	vi.clearAllMocks();
	HTMLElement.prototype.scrollTo = vi.fn();
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {
				/* Layout is simulated in jsdom. */
			}
			disconnect() {
				/* No browser observation to release. */
			}
		},
	);
	h.catalog.mockImplementation((provider: string) => ({
		models: provider === "ollama" ? LOCAL_MODELS : CLAUDE_MODELS,
		loading: false,
		refresh: vi.fn(),
	}));
	h.getStaticProviders.mockResolvedValue({
		providers: [
			{ name: "anthropic", label: "Anthropic" },
			{ name: "openai", label: "OpenAI" },
			{ name: "mistral", label: "Mistral AI" },
			{ name: "gemini", label: "Gemini" },
		],
		status: { anthropic: true, openai: true, mistral: true, gemini: false },
	});
	h.persistUpdateTask.mockResolvedValue(true);
	api.hotSwapPhase = vi.fn().mockResolvedValue({ success: true });
	api.rerunPhase = vi.fn().mockResolvedValue({ success: true });
});
afterEach(() => {
	// Unmount before the stores reset, so no reset re-renders a log view.
	cleanup();
	delete api.hotSwapPhase;
	delete api.rerunPhase;
	useSettingsStore.setState(initialSettings, true);
	useDownloadStore.setState(initialDownloads, true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("TaskLogs phase engine", () => {
	it("offers the configured providers, keeping a phase's own even when unconfigured", async () => {
		renderLogs({
			task: {
				...task,
				metadata: { provider: "anthropic", phaseProviders: { coding: "deepseek" } },
			} as unknown as Task,
		});
		await waitFor(() =>
			expect(options(engine("planning").provider)).toEqual([
				"anthropic",
				"openai",
				"mistral",
			]),
		);
		expect(options(engine("coding").provider)).toEqual([
			"deepseek",
			"anthropic",
			"openai",
			"mistral",
		]);
	});

	it("still shows the phase's provider when the provider list cannot be read", async () => {
		h.getStaticProviders.mockRejectedValue(new Error("no settings"));
		renderLogs();
		await waitFor(() => expect(h.getStaticProviders).toHaveBeenCalled());
		expect(options(engine("planning").provider)).toEqual(["anthropic"]);
	});

	it("drops a provider list that answers after the panel closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		h.getStaticProviders.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const { unmount } = renderLogs();
		unmount();
		await act(async () => answer({ providers: [], status: {} }));
		expect(h.getStaticProviders).toHaveBeenCalledTimes(1);
	});

	it("drops a provider error that arrives after the panel closed", async () => {
		let fail: (reason: unknown) => void = () => undefined;
		h.getStaticProviders.mockReturnValue(
			new Promise((_resolve, reject) => {
				fail = reject;
			}),
		);
		const { unmount } = renderLogs();
		unmount();
		await act(async () => fail(new Error("gone")));
		expect(h.getStaticProviders).toHaveBeenCalledTimes(1);
	});

	it("never offers an embedding model as a local phase's model", () => {
		renderLogs({
			task: {
				...task,
				metadata: { provider: "ollama", phaseModels: { planning: "nomic-embed-text" } },
			} as unknown as Task,
		});
		expect(engine("planning").model).toHaveAttribute("data-value", "");
		expect(options(engine("planning").model)).not.toContain("nomic-embed-text");
	});

	it("has no engine to show for a task without metadata", () => {
		renderLogs({ task: { id: "t1" } as Task });
		expect(selects(section("planning"))).toHaveLength(0);
	});

	it("saves the effort, model and provider of one phase and says so", async () => {
		renderLogs();
		await act(async () => pick(engine("coding").thinking, "high"));
		expect(h.persistUpdateTask).toHaveBeenLastCalledWith("t1", {
			metadata: expect.objectContaining({
				phaseThinking: expect.objectContaining({ coding: "high" }),
			}),
		});
		expect(h.toast).toHaveBeenLastCalledWith({
			title: "Thinking effort updated",
			description: "The thinking effort will be applied when this phase starts.",
		});

		await act(async () => pick(engine("coding").model, "claude-opus-4-8"));
		expect(h.persistUpdateTask).toHaveBeenLastCalledWith("t1", {
			metadata: expect.objectContaining({
				phaseModels: expect.objectContaining({ coding: "claude-opus-4-8" }),
			}),
		});
		expect(h.toast).toHaveBeenLastCalledWith(
			expect.objectContaining({ title: "Model updated" }),
		);
		expect(h.download).not.toHaveBeenCalled();

		await waitFor(() => expect(options(engine("validation").provider)).toContain("openai"));
		await act(async () => pick(engine("validation").provider, "openai"));
		expect(h.persistUpdateTask).toHaveBeenLastCalledWith("t1", {
			metadata: expect.objectContaining({
				phaseProviders: expect.objectContaining({ qa: "openai" }),
			}),
		});
		expect(h.toast).toHaveBeenLastCalledWith(
			expect.objectContaining({ title: "Provider updated" }),
		);
		// A phase that is not running only changes its next run.
		expect(api.hotSwapPhase).not.toHaveBeenCalled();
	});

	it("says why a change could not be saved", async () => {
		h.persistUpdateTask
			.mockResolvedValueOnce(false)
			.mockRejectedValueOnce(new Error("disk full"))
			.mockRejectedValueOnce("refused");
		renderLogs();

		for (const level of ["low", "medium", "high"]) {
			await act(async () => pick(engine("planning").thinking, level));
		}
		const failures = h.toast.mock.calls.map(([arg]) => arg);
		expect(failures).toEqual([
			{
				title: "Update failed",
				description: "An unknown error occurred",
				variant: "destructive",
			},
			{ title: "Update failed", description: "disk full", variant: "destructive" },
			{ title: "Update failed", description: "refused", variant: "destructive" },
		]);
	});

	it("swaps the engine of a running phase at its next turn", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		renderLogs({
			phaseLogs: logs({
				coding: {
					status: "active",
					entries: [entry("writing", { phase: "coding", model: "claude-opus-4-8" })],
				},
			}),
		});

		expect(
			screen.getByText(/Running model: claude-opus-4-8/),
		).toBeInTheDocument();
		await act(async () => pick(engine("coding").thinking, "ultrathink"));
		expect(api.hotSwapPhase).toHaveBeenCalledWith("t1", "coding", { effort: "ultrathink" });
		expect(h.toast).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Hot swap requested" }),
		);
		expect(screen.getByText("Swapping…")).toBeInTheDocument();

		await act(async () => pick(engine("coding").provider, "anthropic"));
		expect(api.hotSwapPhase).toHaveBeenLastCalledWith("t1", "coding", {
			provider: "anthropic",
		});
		await act(async () => pick(engine("coding").model, "claude-sonnet-4-5"));
		expect(api.hotSwapPhase).toHaveBeenLastCalledWith("t1", "coding", {
			model: "claude-sonnet-4-5",
		});

		await act(async () => {
			vi.advanceTimersByTime(25_000);
		});
		expect(screen.queryByText("Swapping…")).not.toBeInTheDocument();
	});

	it("asks for the swap even without the bridge, and names an unknown running model", async () => {
		delete api.hotSwapPhase;
		renderLogs({
			phaseLogs: logs({ planning: { status: "active", entries: [entry("thinking")] } }),
		});
		expect(screen.getByText(/Running model: not reported yet/)).toBeInTheDocument();
		await act(async () => pick(engine("planning").thinking, "low"));
		expect(h.toast).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Hot swap requested" }),
		);
	});
});

describe("TaskLogs phase status", () => {
	it("badges each phase by its status, and an interrupted run", () => {
		const { rerenderWith } = renderLogs({
			phaseLogs: logs({
				planning: { status: "completed", entries: [entry("plan ready")] },
				coding: {
					status: "failed",
					entries: [entry("a", { phase: "coding" }), entry("b", { phase: "coding" })],
				},
				validation: { status: "active" },
			}),
		});
		expect(within(section("planning")).getByText("Complete")).toBeInTheDocument();
		expect(within(section("planning")).getByText("(1 entry)")).toBeInTheDocument();
		expect(within(section("coding")).getByText("Failed")).toBeInTheDocument();
		expect(within(section("coding")).getByText("(2 entries)")).toBeInTheDocument();
		expect(within(section("validation")).getByText("Running")).toBeInTheDocument();
		expect(within(section("validation")).getByText("No logs yet")).toBeInTheDocument();

		rerenderWith({ isStuck: true });
		expect(within(section("validation")).getByText("Interrupted")).toBeInTheDocument();
		rerenderWith({ phaseLogs: logs(), expandedPhases: new Set() });
		expect(within(section("planning")).getByText("Pending")).toBeInTheDocument();

		// A log that has not reached a phase yet shows it as pending too.
		rerenderWith({ phaseLogs: { phases: {} } as unknown as TaskLogsType });
		for (const phase of PHASES) {
			expect(within(section(phase)).getByText("Pending")).toBeInTheDocument();
		}
	});

	it("folds or unfolds a phase from its header", () => {
		const onTogglePhase = vi.fn();
		renderLogs({ onTogglePhase });
		fireEvent.click(section("coding").querySelector("button[aria-controls]") as HTMLElement);
		expect(onTogglePhase).toHaveBeenCalledWith("coding");
	});

	it("shows the selected model's own log file when there is one", () => {
		const own = logs({ planning: { status: "completed", entries: [entry("from its file")] } });
		const { rerenderWith } = renderLogs({
			task: {
				...task,
				metadata: { provider: "anthropic", phaseModels: { planning: "claude-opus-4-8" } },
			} as unknown as Task,
			phaseLogs: logs({ planning: { status: "completed", entries: [entry("shared feed")] } }),
			perLlmLogs: [
				{ provider: "openai", model: "claude-opus-4-8", logs: own },
				{ provider: "anthropic", model: "claude-opus-4-8", logs: own },
			],
		});
		expect(screen.getByText("from its file")).toBeInTheDocument();
		expect(screen.queryByText("shared feed")).not.toBeInTheDocument();

		// A file without this phase has nothing for it.
		rerenderWith({
			perLlmLogs: [
				{
					provider: "anthropic",
					model: "claude-opus-4-8",
					logs: { phases: {} } as unknown as TaskLogsType,
				},
			],
		});
		expect(within(section("planning")).getByText("No logs yet")).toBeInTheDocument();
	});

	it("keeps only the selected model's entries, or all of them when none is its", () => {
		const meta = { provider: "anthropic", phaseModels: { planning: "claude-opus-4-8" } };
		const { rerenderWith } = renderLogs({
			task: { ...task, metadata: meta } as unknown as Task,
			phaseLogs: logs({
				planning: {
					status: "completed",
					entries: [
						entry("opus plan", { provider: "anthropic", model: "claude-opus-4-8" }),
						entry("gpt plan", { provider: "openai", model: "gpt-5" }),
						entry("unnamed", { provider: "anthropic" }),
					],
				},
			}),
		});
		expect(screen.getByText("opus plan")).toBeInTheDocument();
		expect(screen.queryByText("gpt plan")).not.toBeInTheDocument();

		rerenderWith({
			phaseLogs: logs({
				planning: {
					status: "completed",
					entries: [entry("gpt only", { provider: "openai", model: "gpt-5" })],
				},
			}),
		});
		expect(screen.getByText("gpt only")).toBeInTheDocument();
	});

	it("names each model's group, folds it, and lists the newest first when asked", () => {
		useSettingsStore.setState({
			settings: { ...initialSettings.settings, logOrder: "reverse-chronological" },
		});
		const { container } = renderLogs({
			phaseLogs: logs({
				coding: {
					status: "completed",
					entries: [
						entry("by claude", { phase: "coding", provider: "claude", model: "opus" }),
						entry("by acme", { phase: "coding", provider: "acme", model: "a1" }),
						entry("by acme again", { phase: "coding", provider: "acme", model: "a1" }),
						entry("by nobody", { phase: "coding", model: "solo" }),
						entry("unknown model", { phase: "coding", provider: "openai" }),
					],
				},
			}),
		});

		const headers = Array.from(
			within(section("coding")).getAllByRole("button", { name: /Show or hide logs/ }),
		).map((b) => b.textContent);
		expect(headers).toEqual([
			"OpenAI·Unknown model1 entry",
			"solo1 entry",
			"Acme·a12 entries",
			"Claude·opus1 entry",
		]);
		const lines = Array.from(container.querySelectorAll("[data-phase-section='coding'] .whitespace-pre-wrap")).map(
			(el) => el.textContent,
		);
		expect(lines.indexOf("by acme again")).toBeLessThan(lines.indexOf("by acme"));

		const acme = screen.getByRole("button", { name: "Show or hide logs from model a1" });
		fireEvent.click(acme);
		expect(acme).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("by acme")).not.toBeInTheDocument();
	});

	it("uses the configured label of a provider it has no name for", async () => {
		renderLogs({
			phaseLogs: logs({
				planning: {
					status: "completed",
					entries: [entry("by mistral", { provider: "mistral", model: "large" })],
				},
			}),
		});
		const toggle = await screen.findByRole("button", { name: "Show or hide logs from model large" });
		// The configured labels load after the first render, which shows the bare name meanwhile.
		await waitFor(() => expect(toggle).toHaveTextContent("Mistral AI·large"));
	});
});

describe("TaskLogs re-run", () => {
	it("re-runs validation at once and says so", async () => {
		renderLogs();
		const [, , validation] = screen.getAllByRole("button", { name: "Re-run this phase" });
		await act(async () => fireEvent.click(validation));
		expect(api.rerunPhase).toHaveBeenCalledWith("t1", "validation");
		expect(h.toast).toHaveBeenCalledWith({
			title: "Phase restarted",
			description: 'The "Validation" phase will restart.',
		});
	});

	it("asks before re-running planning or coding, which discard later work", async () => {
		renderLogs();
		const [planning, coding] = screen.getAllByRole("button", { name: "Re-run this phase" });

		fireEvent.click(planning);
		expect(await screen.findByText(/Re-running Planning regenerates the plan/)).toBeInTheDocument();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Re-run" })));
		expect(api.rerunPhase).toHaveBeenCalledWith("t1", "planning");

		fireEvent.click(coding);
		expect(await screen.findByText(/Re-running Coding re-executes/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() =>
			expect(screen.queryByText(/Re-running Coding/)).not.toBeInTheDocument(),
		);
		expect(api.rerunPhase).toHaveBeenCalledTimes(1);
	});

	it("says why a re-run failed, and holds the button while it is asked", async () => {
		let answer: (value: unknown) => void = () => undefined;
		(api.rerunPhase as ReturnType<typeof vi.fn>)
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						answer = resolve;
					}),
			)
			.mockResolvedValueOnce({ success: false })
			.mockRejectedValueOnce(new Error("bridge down"));
		renderLogs();
		const validation = () => screen.getAllByRole("button", { name: "Re-run this phase" })[2];

		fireEvent.click(validation());
		expect(validation()).toBeDisabled();
		await act(async () => answer({ success: false, error: "task is running" }));
		await act(async () => fireEvent.click(validation()));
		await act(async () => fireEvent.click(validation()));

		expect(h.toast.mock.calls.map(([arg]) => arg.description)).toEqual([
			"task is running",
			"An unknown error occurred",
			"Error: bridge down",
		]);
	});

	it("tells the user when the bridge cannot re-run", async () => {
		delete api.rerunPhase;
		renderLogs();
		await act(async () =>
			fireEvent.click(screen.getAllByRole("button", { name: "Re-run this phase" })[2]),
		);
		expect(h.toast).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Re-run failed", variant: "destructive" }),
		);
	});
});

describe("TaskLogs comparison", () => {
	const twoModels = () =>
		logs({
			planning: {
				status: "completed",
				entries: [
					entry("plan A", { provider: "openai", model: "gpt-5" }),
					entry("plan B", { provider: "gemini", model: "" }),
					entry("plan C", { provider: "acme", model: "a1" }),
				],
			},
		});

	it("puts two models' plans side by side, swaps them and closes", async () => {
		const { container, rerenderWith } = renderLogs({ phaseLogs: twoModels() });
		fireEvent.click(screen.getByRole("button", { name: "Compare models" }));

		expect(screen.getByText("Plan comparison")).toBeInTheDocument();
		const [left, right] = selects(container);
		expect(left).toHaveAttribute("data-value");
		expect(screen.getByText("plan A")).toBeInTheDocument();
		expect(screen.getByText("plan B")).toBeInTheDocument();
		expect(within(left).getByText("OpenAI · gpt-5")).toBeInTheDocument();
		expect(within(left).getByText("Gemini · Unknown model")).toBeInTheDocument();
		expect(within(left).getByText("Acme · a1")).toBeInTheDocument();

		const leftKey = left.getAttribute("data-value");
		const rightKey = right.getAttribute("data-value");
		fireEvent.click(screen.getByRole("button", { name: "Swap columns" }));
		expect(selects(container)[0]).toHaveAttribute("data-value", rightKey);
		expect(selects(container)[1]).toHaveAttribute("data-value", leftKey);

		const third = options(selects(container)[0]).find(
			(key) => key !== leftKey && key !== rightKey,
		) as string;
		act(() => pick(selects(container)[0], third));
		expect(screen.getByText("plan C")).toBeInTheDocument();

		// A column whose model leaves the log takes another one still there.
		rerenderWith({
			phaseLogs: logs({
				planning: {
					status: "completed",
					entries: [
						entry("plan A3", { provider: "acme", model: "a1" }),
						entry("plan S", { model: "solo" }),
						entry("plan G", { provider: "gemini", model: "g" }),
					],
				},
			}),
		});
		expect(screen.getByText("plan A3")).toBeInTheDocument();
		expect(screen.getByText("plan S")).toBeInTheDocument();
		expect(within(selects(container)[1]).getAllByText("solo").length).toBeGreaterThan(0);

		rerenderWith({
			phaseLogs: logs({
				planning: {
					status: "completed",
					entries: [entry("plan A2", { provider: "openai", model: "gpt-5" })],
				},
			}),
		});
		expect(selects(container)[0]).toHaveAttribute("data-value", leftKey);
		expect(selects(container)[1]).toHaveAttribute("data-value", leftKey);

		fireEvent.keyDown(window, { key: "Enter" });
		expect(screen.getByText("Plan comparison")).toBeInTheDocument();
		fireEvent.keyDown(window, { key: "Escape" });
		expect(screen.queryByText("Plan comparison")).not.toBeInTheDocument();

		rerenderWith({ phaseLogs: twoModels() });
		fireEvent.click(screen.getByRole("button", { name: "Compare models" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(screen.queryByText("Plan comparison")).not.toBeInTheDocument();
	});

	it("gives the log view back its label and keys once the comparison closes", () => {
		const { props } = renderLogs({ phaseLogs: twoModels() });
		fireEvent.click(screen.getByRole("button", { name: "Compare models" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		expect(viewport).toHaveAttribute("role", "region");
		fireEvent.keyDown(viewport, { key: "Home" });
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
	});

	it("numbers the QA passes of a validation run, in the log and side by side", () => {
		renderLogs({
			phaseLogs: logs({
				validation: {
					status: "completed",
					entries: [
						entry("qa one", {
							phase: "validation",
							type: "phase_start",
							provider: "openai",
							model: "gpt-5",
						}),
						entry("qa two", { phase: "validation", provider: "gemini", model: "g" }),
					],
				},
			}),
		});
		const passes = () =>
			Array.from(document.querySelectorAll("[data-substep]")).map((el) =>
				el.getAttribute("data-substep"),
			);
		expect(passes()).toEqual(["QA review — pass #1"]);
		fireEvent.click(screen.getByRole("button", { name: "Compare models" }));
		expect(passes()).toEqual(["QA review — pass #1"]);
	});

	it("shows an empty column when the phase's log goes away", () => {
		const { rerenderWith } = renderLogs({ phaseLogs: twoModels() });
		fireEvent.click(screen.getByRole("button", { name: "Compare models" }));
		rerenderWith({
			phaseLogs: { phases: {} } as unknown as TaskLogsType,
		});
		expect(screen.getAllByText("No logs yet")).toHaveLength(2);
	});
});

describe("TaskLogs local models", () => {
	const local = {
		...task,
		metadata: { provider: "ollama", phaseModels: { planning: "qwen3:8b" } },
	} as unknown as Task;

	beforeEach(() => {
		useSettingsStore.setState({
			settings: { ...initialSettings.settings, globalOllamaModel: "llama3.3" },
		});
	});

	it("lists installed models first, with what each needs", () => {
		useDownloadStore.setState({
			downloads: {
				"mistral-small": { modelName: "mistral-small", status: "downloading", percentage: 42 } as never,
			},
		});
		renderLogs({ task: local });
		const model = engine("planning").model;
		expect(options(model)).toEqual(["llama3.3", "qwen3:8b", "mistral-small", "custom"]);
		expect(within(model).getByText("✓ installed")).toBeInTheDocument();
		expect(within(model).getByText("↓ Download")).toBeInTheDocument();
		expect(within(model).getByText("↓ 42%")).toBeInTheDocument();
		expect(within(model).getByText("⚠ small — not advised for planning")).toBeInTheDocument();
		expect(within(model).getByText("Other (official catalog)")).toBeInTheDocument();
		expect(screen.getAllByTestId("chip")[0]).toHaveTextContent("qwen3:8b|false|-");
	});

	it("shows a queued and a finished download in the list", () => {
		useDownloadStore.setState({
			downloads: {
				"qwen3:8b": { modelName: "qwen3:8b", status: "starting", percentage: 0 } as never,
				"mistral-small": { modelName: "mistral-small", status: "completed", percentage: 100 } as never,
			},
		});
		renderLogs({ task: local });
		const model = engine("planning").model;
		expect(within(model).getByText("queued…")).toBeInTheDocument();
		expect(within(model).getByText("Ready")).toBeInTheDocument();
		expect(screen.getAllByTestId("chip")[0]).toHaveTextContent("qwen3:8b|false|starting");
	});

	it("downloads a model that is not there yet when it is picked", async () => {
		renderLogs({ task: local });
		await act(async () => pick(engine("planning").model, "mistral-small"));
		expect(h.download).toHaveBeenCalledWith("mistral-small");

		h.download.mockClear();
		await act(async () => pick(engine("planning").model, "llama3.3"));
		expect(h.persistUpdateTask).toHaveBeenCalledTimes(2);
		expect(h.download).not.toHaveBeenCalled();
	});

	it("downloads from the list even the model already selected", () => {
		renderLogs({ task: local });
		const model = engine("planning").model;
		const qwen = model.querySelector('button[data-option="qwen3:8b"]') as HTMLElement;
		const llama = model.querySelector('button[data-option="llama3.3"]') as HTMLElement;
		const custom = model.querySelector('button[data-option="custom"]') as HTMLElement;

		fireEvent.pointerUp(qwen);
		fireEvent.keyDown(qwen, { key: "Enter" });
		fireEvent.keyDown(qwen, { key: " " });
		fireEvent.keyDown(qwen, { key: "a" });
		fireEvent.pointerUp(llama);
		fireEvent.keyDown(llama, { key: "Enter" });
		fireEvent.pointerUp(custom);
		fireEvent.keyDown(custom, { key: "Enter" });
		expect(h.download.mock.calls).toEqual([["qwen3:8b"], ["qwen3:8b"], ["qwen3:8b"]]);
	});

	it("opens the official catalog for « other » and uses what is picked there", async () => {
		renderLogs({ task: local });
		await act(async () => pick(engine("planning").model, "custom"));
		expect(h.persistUpdateTask).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "close search" }));
		expect(screen.queryByTestId("official-search")).not.toBeInTheDocument();

		await act(async () => pick(engine("planning").model, "custom"));
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "pick qwen3:14b" })),
		);
		expect(screen.queryByTestId("official-search")).not.toBeInTheDocument();
		expect(h.persistUpdateTask).toHaveBeenCalledWith("t1", {
			metadata: expect.objectContaining({
				phaseModels: expect.objectContaining({ planning: "qwen3:14b" }),
			}),
		});
		expect(h.download).toHaveBeenCalledWith("qwen3:14b");
	});

	it("gives the focus back to the model list after a pick, but not to « other »", async () => {
		renderLogs({ task: local });
		const trigger = () => engine("planning").model.querySelector("[data-trigger]");
		await act(async () => pick(engine("planning").model, "llama3.3"));
		expect(document.activeElement).toBe(trigger());

		(document.activeElement as HTMLElement).blur();
		await act(async () => pick(engine("planning").model, "custom"));
		expect(screen.getByTestId("official-search")).toBeInTheDocument();
		expect(document.activeElement).not.toBe(trigger());
	});

	it("opens the catalog by itself for a phase saved on « other »", () => {
		renderLogs({
			task: {
				...local,
				metadata: { provider: "ollama", phaseModels: { planning: "custom" } },
			} as unknown as Task,
		});
		expect(screen.getByTestId("official-search")).toBeInTheDocument();
		expect(within(section("planning")).queryByTestId("chip")).not.toBeInTheDocument();
	});

	it("drives the download chip and refreshes the list once a model lands", () => {
		const refresh = vi.fn();
		h.catalog.mockImplementation((provider: string) => ({
			models: provider === "ollama" ? LOCAL_MODELS : CLAUDE_MODELS,
			loading: false,
			refresh,
		}));
		renderLogs({ task: local });
		const chip = within(section("planning")).getByTestId("chip");
		fireEvent.click(within(chip).getByRole("button", { name: "chip download" }));
		fireEvent.click(within(chip).getByRole("button", { name: "chip cancel" }));
		useDownloadStore.setState({
			downloads: { "qwen3:8b": { modelName: "qwen3:8b", status: "failed", percentage: 0 } as never },
		});
		fireEvent.click(
			within(within(section("planning")).getByTestId("chip")).getByRole("button", {
				name: "chip dismiss",
			}),
		);
		expect(h.download).toHaveBeenCalledWith("qwen3:8b");
		expect(h.cancel).toHaveBeenCalledWith("qwen3:8b");
		expect(useDownloadStore.getState().downloads["qwen3:8b"]).toBeUndefined();

		h.downloadOptions.current?.onDownloaded?.("qwen3:8b");
		expect(refresh).toHaveBeenCalled();
	});

	it("says nothing about installation while the catalog loads", () => {
		h.catalog.mockImplementation(() => ({ models: LOCAL_MODELS, loading: true, refresh: vi.fn() }));
		renderLogs({ task: local });
		expect(within(section("planning")).getByTestId("chip")).toHaveTextContent(
			"qwen3:8b|undefined|-",
		);
	});
});

describe("TaskLogs viewport", () => {
	function layout(
		container: HTMLElement,
		metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
	) {
		for (const [key, value] of Object.entries(metrics)) {
			Object.defineProperty(container, key, { configurable: true, value });
		}
	}

	it("labels the viewport and answers Ctrl+F, Home and End", () => {
		const { props } = renderLogs({
			phaseLogs: logs({ planning: { status: "completed", entries: [entry("x")] } }),
		});
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		expect(viewport).toHaveAttribute("role", "region");
		layout(viewport, { scrollHeight: 2000, clientHeight: 400, scrollTop: 0 });

		fireEvent.keyDown(viewport, { key: "f", ctrlKey: true });
		expect(screen.getByPlaceholderText("Search logs…")).toHaveFocus();
		fireEvent.keyDown(viewport, { key: "F", metaKey: true });
		fireEvent.keyDown(viewport, { key: "Home" });
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
		fireEvent.keyDown(viewport, { key: "End" });
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 2000, behavior: "smooth" });
		const calls = (viewport.scrollTo as ReturnType<typeof vi.fn>).mock.calls.length;
		fireEvent.keyDown(viewport, { key: "x" });
		expect((viewport.scrollTo as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
	});

	it("shows the floating buttons on hover once the log is scrolled", () => {
		const onLogsScroll = vi.fn();
		const { props, container } = renderLogs({ onLogsScroll });
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		layout(viewport, { scrollHeight: 2000, clientHeight: 400, scrollTop: 800 });
		fireEvent.scroll(viewport);
		expect(onLogsScroll).toHaveBeenCalled();

		const wrapper = container.firstElementChild as HTMLElement;
		const top = screen.getByRole("button", { name: "Back to top" });
		const bottom = screen.getByRole("button", { name: "Jump to latest" });
		expect(top).toHaveClass("pointer-events-none");
		fireEvent.mouseEnter(wrapper);
		expect(top).toHaveClass("pointer-events-auto");
		expect(bottom).toHaveClass("pointer-events-auto");
		fireEvent.click(bottom);
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 2000, behavior: "smooth" });
		fireEvent.mouseLeave(wrapper);
		expect(top).toHaveClass("pointer-events-none");
		fireEvent.focus(top);
		expect(top).toHaveClass("pointer-events-auto");
		fireEvent.blur(top);
		expect(top).toHaveClass("pointer-events-none");
	});

	it("follows the phase and its sub-step under the top of the viewport", () => {
		const onVisiblePhaseChange = vi.fn();
		const { props } = renderLogs({
			onVisiblePhaseChange,
			phaseLogs: logs({
				planning: { status: "completed", entries: [entry("p")] },
				coding: {
					status: "active",
					entries: [
						entry("first", { phase: "coding", subtask_id: "1.1" }),
						entry("second", { phase: "coding", subtask_id: "1.2" }),
					],
				},
			}),
		});
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		layout(viewport, { scrollHeight: 2000, clientHeight: 400, scrollTop: 300 });
		const at = (el: Element, top: number) => {
			el.getBoundingClientRect = () => ({ top }) as DOMRect;
		};
		at(viewport, 100);
		at(section("planning"), 0);
		at(section("coding"), 400);
		at(section("validation"), 900);
		const steps = Array.from(viewport.querySelectorAll("[data-substep]"));
		for (const step of steps) at(step, 600);

		fireEvent.scroll(viewport);
		expect(onVisiblePhaseChange).toHaveBeenLastCalledWith("planning");

		// Nothing above the top yet: the running phase's first sub-step is shown.
		at(section("planning"), 300);
		fireEvent.scroll(viewport);
		expect(onVisiblePhaseChange).toHaveBeenLastCalledWith(null);

		at(section("coding"), 50);
		if (steps[0]) at(steps[0], 60);
		fireEvent.scroll(viewport);
		expect(onVisiblePhaseChange).toHaveBeenLastCalledWith("coding");
	});

	it("opens and scrolls to the phase the bar names", () => {
		const onTogglePhase = vi.fn();
		const { props } = renderLogs({
			onTogglePhase,
			expandedPhases: new Set(),
			phaseLogs: logs({ planning: { status: "active", entries: [entry("go")] } }),
		});
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		viewport.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
		section("planning").getBoundingClientRect = () => ({ top: 150 }) as DOMRect;
		fireEvent.click(screen.getByTitle("Click to jump to the start of this step"));
		expect(onTogglePhase).toHaveBeenCalledWith("planning");
		expect(viewport.scrollTo).toHaveBeenLastCalledWith({ top: 42, behavior: "smooth" });
	});

	it("only scrolls to an open phase, and not to one the filter hides", () => {
		const onTogglePhase = vi.fn();
		const { props } = renderLogs({
			onTogglePhase,
			phaseLogs: logs({ planning: { status: "active", entries: [entry("go")] } }),
		});
		const viewport = props.logsContainerRef.current as HTMLDivElement;
		const scrollTo = vi.fn();
		viewport.scrollTo = scrollTo;
		fireEvent.click(screen.getByTitle("Click to jump to the start of this step"));
		expect(onTogglePhase).not.toHaveBeenCalled();
		expect(scrollTo).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		fireEvent.click(screen.getByRole("button", { name: "Planning" }));
		expect(section("planning")).toBeNull();
		scrollTo.mockClear();
		fireEvent.click(screen.getByTitle("Click to jump to the start of this step"));
		expect(scrollTo).not.toHaveBeenCalled();
	});
});

describe("TaskLogs search and raw logs", () => {
	it("says no entry matches a search, or the filters", () => {
		renderLogs({
			phaseLogs: logs({ planning: { status: "completed", entries: [entry("hello")] } }),
		});
		fireEvent.change(screen.getByPlaceholderText("Search logs…"), {
			target: { value: "absent" },
		});
		expect(screen.getByText("No log entry matches “absent”.")).toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("Search logs…"), { target: { value: "" } });

		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		fireEvent.click(screen.getByRole("button", { name: "Messages" }));
		expect(screen.getByText("No log entry matches the filters.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Messages" }));
		expect(screen.getByText("hello")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Messages" }));

		// The last kind left stays on: a filter that hides everything is a dead end.
		for (const kind of ["Tools", "Errors", "Warnings"]) {
			fireEvent.click(screen.getByRole("button", { name: kind }));
		}
		const status = screen.getByRole("button", { name: "Status" });
		fireEvent.click(status);
		expect(status).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		expect(screen.getByText("hello")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Planning" }));
		expect(section("planning")).toBeNull();
	});

	it("shows an old task's raw log, filtered by the search", () => {
		renderLogs({
			phaseLogs: null,
			task: { ...task, logs: ["line one\n", "error two\n"] } as unknown as Task,
		});
		expect(document.querySelector("pre")).toHaveTextContent("line one error two");
		fireEvent.change(screen.getByPlaceholderText("Search logs…"), {
			target: { value: "error" },
		});
		expect(document.querySelector("pre")?.textContent).toBe("error two");
		fireEvent.change(screen.getByPlaceholderText("Search logs…"), {
			target: { value: "zzz" },
		});
		expect(document.querySelector("pre")?.textContent).toBe("No results");
	});

	it("waits while loading, and says when there is nothing yet", () => {
		const { rerenderWith } = renderLogs({ isLoadingLogs: true });
		expect(screen.queryByPlaceholderText("Search logs…")).not.toBeInTheDocument();
		rerenderWith({ isLoadingLogs: false, phaseLogs: null, task: { ...task, logs: [] } as unknown as Task });
		expect(screen.getByText("No logs yet")).toBeInTheDocument();
		expect(screen.getByText("Logs will appear here when the task runs")).toBeInTheDocument();
	});
});
