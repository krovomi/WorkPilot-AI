/** @vitest-environment jsdom */
/**
 * The change graph tab around the graph itself: every way reading the diff
 * ends, the cards and lanes drawn on the canvas, the story and the details
 * panel, focusing the canvas on what is picked, a selection that outlives a
 * refresh, the footnotes and the export.
 *
 * The graph is built by `buildChangeGraph` (tested in shared/utils); here it
 * is handed a graph shaped for each case, and the sentences still come from
 * the real describe functions. ReactFlow measures the DOM, which jsdom lacks:
 * the stand-in renders the app's own node components and exposes each edge's
 * style.
 */
import "@testing-library/jest-dom/vitest";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import type {
	ChangeEdge,
	ChangeGraph,
	ChangeNode,
} from "../../../../shared/utils/change-graph";
import { TaskChangeGraph } from "../TaskChangeGraph";

const h = vi.hoisted(() => ({
	graph: null as unknown,
	init: true,
	fitView: vi.fn(),
	saveAs: vi.fn(),
	build: vi.fn(),
}));

vi.mock("../../../../shared/utils/change-graph", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../../../../shared/utils/change-graph")>();
	return {
		...actual,
		buildChangeGraph: (...args: Parameters<typeof actual.buildChangeGraph>) => {
			h.build(...args);
			return h.graph ?? actual.buildChangeGraph(...args);
		},
	};
});

vi.mock("file-saver", () => ({ saveAs: h.saveAs }));
vi.mock("reactflow/dist/style.css", () => ({}));
vi.mock("reactflow", async () => {
	const { useEffect } = await import("react");
	type FlowNode = { id: string; type: string; data: unknown };
	type FlowEdge = {
		id: string;
		animated: boolean;
		zIndex: number;
		style: { strokeWidth: number; opacity: number; strokeDasharray?: string };
	};
	function ReactFlow({
		nodes,
		edges,
		nodeTypes,
		onInit,
		onNodeClick,
		onEdgeClick,
		onPaneClick,
		children,
	}: {
		nodes: FlowNode[];
		edges: FlowEdge[];
		nodeTypes: Record<string, ComponentType<{ data: unknown }>>;
		onInit: (flow: unknown) => void;
		onNodeClick: (event: unknown, node: FlowNode) => void;
		onEdgeClick: (event: unknown, edge: FlowEdge) => void;
		onPaneClick: () => void;
		children: ReactNode;
	}) {
		useEffect(() => {
			if (h.init) onInit({ fitView: h.fitView });
		}, [onInit]);
		return (
			<div>
				<button type="button" onClick={onPaneClick}>
					pane
				</button>
				{nodes.map((node) => {
					const Card = nodeTypes[node.type];
					return (
						<div key={node.id} data-testid={`flow:${node.id}`}>
							<button type="button" onClick={() => onNodeClick({}, node)}>
								{`node:${node.id}`}
							</button>
							<Card data={node.data} />
						</div>
					);
				})}
				{edges.map((edge) => (
					<button
						key={edge.id}
						type="button"
						data-animated={String(edge.animated)}
						data-width={edge.style.strokeWidth}
						data-opacity={edge.style.opacity}
						data-dash={edge.style.strokeDasharray ?? ""}
						data-z={edge.zIndex}
						onClick={() => onEdgeClick({}, edge)}
					>
						{`edge:${edge.id}`}
					</button>
				))}
				{children}
			</div>
		);
	}
	return {
		__esModule: true,
		default: ReactFlow,
		Background: () => null,
		BackgroundVariant: { Dots: "dots" },
		Controls: () => null,
		Handle: () => null,
		MarkerType: { ArrowClosed: "arrowclosed" },
		Position: { Left: "left", Right: "right" },
	};
});

function node(over: Partial<ChangeNode> & Pick<ChangeNode, "id" | "name">): ChangeNode {
	return {
		kind: "class",
		layer: "domain",
		status: "added",
		file: `src/${over.name}.cs`,
		additions: 3,
		deletions: 1,
		members: [],
		subtaskIds: [],
		...over,
	};
}

function edge(over: Partial<ChangeEdge> & Pick<ChangeEdge, "id" | "source" | "target">): ChangeEdge {
	return { relation: "uses", sharedMembers: [], ...over };
}

const profile = node({
	id: "A",
	name: "UserProfile",
	status: "modified",
	members: [{ name: "BirthDate", kind: "property", change: "added" }],
	subtaskIds: ["s1", "s2"],
});
const dto = node({ id: "B", name: "UserProfileDto", kind: "record", role: "dto", layer: "application" });
const tests = node({ id: "C", name: "UserProfileTests", role: "test", layer: "tests", subtaskIds: ["s3"] });
const legacy = node({ id: "D", name: "LegacyProfile", status: "deleted" });

const graph: ChangeGraph = {
	nodes: [profile, legacy, dto, tests],
	edges: [
		edge({ id: "e1", source: "B", target: "A", relation: "maps", sharedMembers: ["BirthDate"] }),
		edge({ id: "e2", source: "C", target: "B", relation: "tests", evidence: "var dto = UserProfileDto.From(p);" }),
		edge({ id: "e3", source: "D", target: "A", sharedMembers: ["Id"], evidence: "LegacyProfile : UserProfile" }),
	],
	layers: ["domain", "application", "tests"],
	skippedFiles: ["pnpm-lock.yaml"],
	truncatedFiles: ["src/a.ts", "src/b.ts"],
};

const task = {
	id: "task-1",
	specId: "001-birth-date",
	title: "Birth date",
	subtasks: [
		{ id: "s1", title: "Add the birth date", description: "Add the birth date" },
		{ id: "s2", title: "", description: "Store it with the profile" },
		{ id: "s3", title: "Cover the mapping" },
	],
} as unknown as Task;

const getWorktreeDiff = vi.fn();
const original = window.electronAPI;

beforeEach(async () => {
	await i18n.changeLanguage("en");
	h.graph = graph;
	h.init = true;
	h.fitView.mockReset();
	h.saveAs.mockReset();
	h.build.mockReset();
	getWorktreeDiff.mockReset();
	getWorktreeDiff.mockResolvedValue({ success: true, data: { files: [] } });
	(window as unknown as { electronAPI: unknown }).electronAPI = { getWorktreeDiff };
});
afterEach(() => {
	cleanup();
	window.electronAPI = original;
});

const panel = () => screen.getByRole("complementary");
const edgeButton = (id: string) => screen.getByRole("button", { name: `edge:${id}` });

async function showGraph(props: { task?: Task } = {}) {
	const view = render(<TaskChangeGraph task={props.task ?? task} />);
	await screen.findByText("What the task did");
	// The canvas hands over its instance in an effect, after the first paint.
	await act(async () => undefined);
	return view;
}

describe("TaskChangeGraph: reading the diff", () => {
	it.each([
		["a refusal", { success: false, error: "no worktree" }],
		["an answer without data", { success: true }],
	])("says the diff is not available after %s", async (_name, answer) => {
		getWorktreeDiff.mockResolvedValue(answer);
		render(<TaskChangeGraph task={task} />);
		expect(screen.getByText("Reading the task diff…")).toBeInTheDocument();
		expect(
			await screen.findByText("This task's diff is not available (no worktree, or already merged)."),
		).toBeInTheDocument();
		expect(getWorktreeDiff).toHaveBeenCalledWith("task-1");
	});

	it.each([
		["the error's message", new Error("git exited 128"), "Could not read the diff: git exited 128"],
		["anything else thrown, as text", "EPIPE", "Could not read the diff: EPIPE"],
	])("shows %s when reading fails", async (_name, thrown, message) => {
		getWorktreeDiff.mockRejectedValue(thrown);
		render(<TaskChangeGraph task={task} />);
		const shown = await screen.findByText(message);
		expect(shown).toHaveClass("text-destructive");
	});

	it("says there is nothing to draw when the diff lists no file, without a plan either", async () => {
		h.graph = null;
		getWorktreeDiff.mockResolvedValue({ success: true, data: {} });
		const bare = { ...task, subtasks: undefined } as unknown as Task;
		render(<TaskChangeGraph task={bare} />);
		expect(
			await screen.findByText("Nothing to draw yet: the task has not written anything in its worktree."),
		).toBeInTheDocument();
		expect(h.build).toHaveBeenCalledWith([], []);
	});

	it("ignores an answer or a failure that arrives after the tab closed", async () => {
		let answer: ((value: unknown) => void) | undefined;
		let fail: ((reason: unknown) => void) | undefined;
		getWorktreeDiff
			.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
			.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
		const first = render(<TaskChangeGraph task={task} />);
		first.unmount();
		const second = render(<TaskChangeGraph task={task} />);
		second.unmount();
		await act(async () => {
			answer?.({ success: true, data: { files: [] } });
			fail?.(new Error("late"));
		});
		expect(h.build).not.toHaveBeenCalled();
		expect(screen.queryByText(/late/)).toBeNull();
	});
});

describe("TaskChangeGraph: the canvas", () => {
	it("draws a lane per layer and a card per element", async () => {
		await showGraph();
		expect(within(screen.getByTestId("flow:lane:domain")).getByText("Domain")).toBeInTheDocument();
		expect(within(screen.getByTestId("flow:lane:tests")).getByText("Tests")).toBeInTheDocument();

		const card = screen.getByTestId("flow:A");
		expect(within(card).getByText("UserProfile")).toBeInTheDocument();
		expect(within(card).getByText("+3")).toBeInTheDocument();
		expect(within(card).getByText("−1")).toBeInTheDocument();
		expect(within(card).getByText("· 1 ◆")).toBeInTheDocument();
		expect(within(screen.getByTestId("flow:B")).queryByText(/◆/)).toBeNull();
		expect(within(screen.getByTestId("flow:D")).getByText("Deleted")).toBeInTheDocument();
	});

	it("animates the links that carry data and dashes the test links", async () => {
		await showGraph();
		expect(edgeButton("e1")).toHaveAttribute("data-animated", "true");
		expect(edgeButton("e3")).toHaveAttribute("data-animated", "true");
		expect(edgeButton("e2")).toHaveAttribute("data-animated", "false");
		expect(edgeButton("e2")).toHaveAttribute("data-dash", "4 3");
		expect(edgeButton("e1")).toHaveAttribute("data-dash", "");
		expect(edgeButton("e1")).toHaveAttribute("data-opacity", "1");
	});

	it("focuses a picked card and its neighbours, and dims the rest", async () => {
		await showGraph();
		fireEvent.click(screen.getByRole("button", { name: "node:A" }));
		expect(h.fitView).toHaveBeenCalledWith(
			expect.objectContaining({ nodes: [{ id: "A" }], duration: 400 }),
		);
		const selected = screen.getByTestId("flow:A").querySelector(".ring-2");
		expect(selected).not.toBeNull();
		expect(screen.getByTestId("flow:C").querySelector(".opacity-30")).not.toBeNull();
		expect(screen.getByTestId("flow:D").querySelector(".opacity-30")).toBeNull();
		expect(edgeButton("e2")).toHaveAttribute("data-opacity", "0.15");
		expect(edgeButton("e3")).toHaveAttribute("data-opacity", "1");
	});

	it("focuses both ends of a picked link and draws it thicker", async () => {
		await showGraph();
		fireEvent.click(edgeButton("e2"));
		expect(h.fitView).toHaveBeenCalledWith(
			expect.objectContaining({ nodes: [{ id: "C" }, { id: "B" }] }),
		);
		expect(edgeButton("e2")).toHaveAttribute("data-width", "3");
		expect(edgeButton("e2")).toHaveAttribute("data-z", "10");
		expect(edgeButton("e1")).toHaveAttribute("data-width", "1.5");
		expect(screen.getByTestId("flow:A").querySelector(".opacity-30")).not.toBeNull();
	});

	it("ignores a click on a lane and goes back to the story on the background", async () => {
		await showGraph();
		fireEvent.click(screen.getByRole("button", { name: "node:lane:domain" }));
		expect(h.fitView).not.toHaveBeenCalled();
		expect(within(panel()).getByText("What the task did")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "node:B" }));
		expect(screen.getByTestId("change-graph-node-details")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "pane" }));
		expect(screen.queryByTestId("change-graph-node-details")).toBeNull();
	});

	it("still opens the details before the canvas is ready to move", async () => {
		h.init = false;
		await showGraph();
		fireEvent.click(screen.getByRole("button", { name: "node:B" }));
		expect(screen.getByTestId("change-graph-node-details")).toBeInTheDocument();
		expect(h.fitView).not.toHaveBeenCalled();
	});
});

describe("TaskChangeGraph: the story and the details", () => {
	it("tells each layer's elements and opens one from its sentence", async () => {
		await showGraph();
		const story = within(panel());
		const sentences = story.getAllByRole("button");
		expect(sentences.length).toBe(7); // four elements, three links
		fireEvent.click(story.getByRole("button", { name: /^I created the DTO UserProfileDto/ }));
		const details = screen.getByTestId("change-graph-node-details");
		expect(details).toHaveTextContent("src/UserProfileDto.cs");
		expect(details).toHaveTextContent("Application");
		expect(details).toHaveTextContent("+3 / −1 lines");
		expect(details).not.toHaveTextContent("Members touched");
		expect(details).not.toHaveTextContent("Plan subtasks");
	});

	it("opens a link from the story", async () => {
		await showGraph();
		const story = within(panel());
		fireEvent.click(story.getAllByRole("button", { name: /^↳/ })[0]);
		expect(screen.getByTestId("change-graph-edge-details")).toBeInTheDocument();
		expect(h.fitView).toHaveBeenCalled();
	});

	it("lists a card's members, plan subtasks and links both ways", async () => {
		await showGraph();
		fireEvent.click(screen.getByRole("button", { name: "node:A" }));
		const details = within(screen.getByTestId("change-graph-node-details"));
		expect(details.getByText("Members touched")).toBeInTheDocument();
		expect(details.getByText("BirthDate")).toBeInTheDocument();
		expect(details.getByText("added")).toBeInTheDocument();
		// A subtask's description is shown only when it says more than its title.
		expect(details.getByText("Add the birth date")).toBeInTheDocument();
		expect(details.getAllByText("Add the birth date")).toHaveLength(1);
		expect(details.getByText("s2")).toBeInTheDocument();
		expect(details.getByText("Store it with the profile")).toBeInTheDocument();
		expect(details.queryByText("Cover the mapping")).toBeNull();
		expect(details.getByText("What uses it")).toBeInTheDocument();
		expect(details.queryByText("What it uses")).toBeNull();

		const uses = details.getByText("What uses it").parentElement as HTMLElement;
		fireEvent.click(within(uses).getAllByRole("button")[0]);
		expect(screen.getByTestId("change-graph-edge-details")).toBeInTheDocument();
	});

	it("shows a card's outgoing links, and none of a plan when the task has none", async () => {
		await showGraph({ task: { ...task, subtasks: undefined } as unknown as Task });
		fireEvent.click(screen.getByRole("button", { name: "node:C" }));
		const details = within(screen.getByTestId("change-graph-node-details"));
		expect(details.getByText("What it uses")).toBeInTheDocument();
		expect(details.queryByText("What uses it")).toBeNull();
		expect(details.queryByText("Plan subtasks")).toBeNull();
	});

	it("explains a link without a line of code, and opens either end", async () => {
		await showGraph();
		fireEvent.click(edgeButton("e1"));
		const details = within(screen.getByTestId("change-graph-edge-details"));
		expect(details.getByText("carries")).toBeInTheDocument();
		expect(
			details.getByText("Link inferred from members added on both sides."),
		).toBeInTheDocument();
		const [from] = details
			.getAllByRole("button")
			.filter((b) => b.className.includes("text-primary"));
		fireEvent.click(from);
		expect(screen.getByTestId("change-graph-node-details")).toHaveTextContent("UserProfileDto");
	});

	it("shows the line of code that carries a link", async () => {
		await showGraph();
		fireEvent.click(edgeButton("e2"));
		expect(screen.getByText("var dto = UserProfileDto.From(p);").tagName).toBe("PRE");
	});

	it("goes back to the story from the details", async () => {
		await showGraph();
		fireEvent.click(edgeButton("e3"));
		fireEvent.click(within(panel()).getByRole("button", { name: "What the task did" }));
		expect(screen.queryByTestId("change-graph-edge-details")).toBeNull();
		expect(within(panel()).getByText("Click a sentence to find it in the graph.")).toBeInTheDocument();
	});

	it("notes the files left out of the graph, with their names on hover", async () => {
		await showGraph();
		const truncated = screen.getByText("2 more files are not drawn, to keep the graph readable");
		expect(truncated).toHaveAttribute("title", "src/a.ts\nsrc/b.ts");
		expect(screen.getByText("1 generated file ignored (lockfile, snapshot…)")).toHaveAttribute(
			"title",
			"pnpm-lock.yaml",
		);
	});

	it.each([
		["only truncated files", { skippedFiles: [], truncatedFiles: ["x.ts"] }, /not drawn/, /ignored/],
		["only skipped files", { skippedFiles: ["a.lock", "b.lock"], truncatedFiles: [] }, /ignored/, /not drawn/],
	])("notes %s", async (_name, files, shown, hidden) => {
		h.graph = { ...graph, ...files };
		await showGraph();
		expect(screen.getByText(shown)).toBeInTheDocument();
		expect(screen.queryByText(hidden)).toBeNull();
	});

	it("has no footnote when every file is drawn", async () => {
		h.graph = { ...graph, skippedFiles: [], truncatedFiles: [] };
		await showGraph();
		expect(screen.queryByText(/not drawn|ignored/)).toBeNull();
	});
});

describe("TaskChangeGraph: refreshing and exporting", () => {
	it.each([
		["card", "node:A"],
		["link", "edge:e2"],
	])("keeps only the way back when the picked %s is gone after a refresh", async (_name, button) => {
		await showGraph();
		fireEvent.click(screen.getByRole("button", { name: button }));
		h.graph = { ...graph, nodes: [dto], edges: [], layers: ["application"] };
		fireEvent.click(screen.getByRole("button", { name: "Re-read the diff" }));
		await screen.findByTestId("flow:B");
		expect(getWorktreeDiff).toHaveBeenCalledTimes(2);
		expect(screen.queryByTestId("change-graph-node-details")).toBeNull();
		expect(screen.queryByTestId("change-graph-edge-details")).toBeNull();
		expect(within(panel()).getByRole("button", { name: "What the task did" })).toBeInTheDocument();
		// Nothing left to focus on: every card is dimmed.
		expect(screen.getByTestId("flow:B").querySelector(".opacity-30")).not.toBeNull();
	});

	it.each([
		["the spec", task, "001-birth-date-change-graph.json"],
		["the task when there is no spec", { ...task, specId: "" } as unknown as Task, "task-1-change-graph.json"],
	])("exports the graph in Graphify's format, named after %s", async (_name, which, file) => {
		await showGraph({ task: which });
		fireEvent.click(screen.getByRole("button", { name: "Export graph.json (Graphify)" }));
		const [blob, name] = h.saveAs.mock.calls[0] as [Blob, string];
		expect(name).toBe(file);
		expect(blob.type).toBe("application/json");
		const document = JSON.parse(await blob.text()) as { nodes: Array<{ id: string }> };
		expect(document.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["A", "B", "C", "D"]));
	});
});
