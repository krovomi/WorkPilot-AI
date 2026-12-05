/** @vitest-environment jsdom */
/**
 * TaskArchitectureDelta, beyond its refusals: a comparison in progress, the
 * Regenerate button, a failure explained with whatever reason is known, and
 * the rendered delta itself.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";

import type { ArchitectureDeltaStatus } from "../../../../main/architecture-visualizer-service";
import type { Task } from "../../../../shared/types";
import { type ArchitectureDeltaEntry, useArchitectureDeltaStore } from "../../../stores/architecture-delta-store";
import { TaskArchitectureDelta } from "../TaskArchitectureDelta";

const task = { id: "task-1", title: "Split the cache", specsPath: "/p/specs/001" } as Task;

function status(over: Partial<ArchitectureDeltaStatus>): ArchitectureDeltaStatus {
	return {
		status: "mapped",
		reason: "",
		baselineRevision: null,
		headRevision: null,
		summary: {},
		continuity: {},
		artifact: null,
		receipt: null,
		generatedAt: "",
		hasChanges: false,
		...over,
	};
}

function entry(over: Partial<ArchitectureDeltaEntry>): ArchitectureDeltaEntry {
	return { status: null, loading: false, running: false, error: null, artifactUrl: null, progress: "", ...over };
}

const regenerate = vi.fn();

beforeEach(() => {
	regenerate.mockReset();
	useArchitectureDeltaStore.setState({ byTask: {}, regenerate });
});
afterEach(cleanup);

function show(value: ArchitectureDeltaEntry | undefined, props: { task?: Task; projectPath?: string | null } = {}) {
	const projectPath = props.projectPath === undefined ? "/p" : (props.projectPath ?? undefined);
	return render(<TaskArchitectureDelta task={props.task ?? task} projectPath={projectPath} entry={value} />);
}

describe("TaskArchitectureDelta", () => {
	it("shows the comparison's progress while it runs", () => {
		show(entry({ running: true, progress: "reading the map…" }));
		expect(screen.getByText("Comparing…")).toBeInTheDocument();
		expect(screen.getByText("reading the map…")).toBeInTheDocument();
	});

	it.each([
		["before anything is known", undefined],
		["while it loads", entry({ loading: true, status: status({ hasChanges: true }) })],
		["without a status", entry({})],
	])("renders nothing %s", (_label, value) => {
		expect(show(value).container).toBeEmptyDOMElement();
	});

	it("regenerates with the task's description, else its title", () => {
		show(entry({ status: status({ status: "no-baseline" }) }), {
			task: { ...task, description: "Move the cache out" } as Task,
		});
		fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
		expect(regenerate).toHaveBeenCalledWith({
			taskId: "task-1",
			projectDir: "/p",
			specDir: "/p/specs/001",
			taskSummary: "Move the cache out",
		});
		cleanup();
		show(entry({ status: status({ status: "no-baseline" }) }));
		fireEvent.click(screen.getByRole("button", { name: "Regenerate" }));
		expect(regenerate).toHaveBeenLastCalledWith(expect.objectContaining({ taskSummary: "Split the cache" }));
	});

	it("cannot regenerate without a project", () => {
		show(entry({ status: status({ status: "no-baseline" }) }), { projectPath: null });
		expect(screen.getByRole("button", { name: "Regenerate" })).toBeDisabled();
	});

	it("says an unreliable comparison kept 0 of 0 when the counts are missing, and lists no lost ids", () => {
		const { container } = show(entry({ status: status({ status: "unreliable-ids", continuity: {} }) }));
		expect(container.textContent).toMatch(/only 0 of 0/);
		expect(screen.queryByText("Identifiers no longer present")).toBeNull();
	});

	it("lists the identifiers an unreliable comparison lost", () => {
		show(entry({ status: status({ status: "unreliable-ids", continuity: { kept: 1, total: 3, lost: ["cache"] } }) }));
		expect(screen.getByText("Identifiers no longer present")).toBeInTheDocument();
		expect(screen.getByText("cache")).toBeInTheDocument();
	});

	it.each([
		["its own reason", "renderer crashed", null, "renderer crashed"],
		["the entry's error", "", "IPC timed out", "IPC timed out"],
	])("explains a failure with %s", (_label, reason, error, shown) => {
		show(entry({ error, status: status({ status: "failed", reason }) }));
		expect(screen.getByText("The comparison failed")).toBeInTheDocument();
		expect(screen.getByText(shown)).toBeInTheDocument();
	});

	it("leaves the body out of a failure nobody explained", () => {
		const { container } = show(entry({ status: status({ status: "failed" }) }));
		expect(screen.getByText("The comparison failed")).toBeInTheDocument();
		expect(container.querySelector("p")).toBeNull();
	});

	it("shows the rendered delta in a webview, against the recorded baseline", () => {
		const { container } = show(
			entry({
				artifactUrl: "file:///p/delta.html",
				status: status({ hasChanges: true, summary: { boundaries: { changed: 1 }, connections: null } as never }),
			}),
		);
		expect(screen.getByText("Compared with the recorded baseline")).toBeInTheDocument();
		expect(screen.getByText("1 boundary changed")).toBeInTheDocument();
		expect(container.querySelector("webview")).toHaveAttribute("src", "file:///p/delta.html");
	});

	it("counts nothing for a delta with no summary", () => {
		const { container } = show(entry({ status: status({ hasChanges: true, summary: undefined as never }) }));
		expect(screen.getByText("What this task changed")).toBeInTheDocument();
		expect(container.querySelector("webview")).toBeNull();
	});
});
