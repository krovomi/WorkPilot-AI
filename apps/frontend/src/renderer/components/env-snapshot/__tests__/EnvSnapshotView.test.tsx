/**
 * @vitest-environment jsdom
 */
/**
 * The environment snapshots page: the project's snapshots loaded and listed,
 * one captured with its label, the selected one detailed (system, commit,
 * modified files, toolchains, lockfiles), then replayed as a Dockerfile, a Nix
 * shell or a script, previewed, copied or exported.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvSnapshot } from "../../../../preload/api/modules/env-snapshot-api";
import i18n from "../../../../shared/i18n";
import { formatAppDateTime } from "../../../lib/date-format";
import { useEnvSnapshotStore } from "../../../stores/env-snapshot-store";
import { EnvSnapshotView } from "../EnvSnapshotView";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`envSnapshot:${key}`, options);
const actions = {
	load: vi.fn(() => Promise.resolve()),
	capture: vi.fn(() => Promise.resolve()),
	select: vi.fn(),
	replay: vi.fn(() => Promise.resolve()),
	exportSnapshot: vi.fn(() => Promise.resolve()),
};
const writeText = vi.fn(() => Promise.resolve());

function snapshot(id: string, extra: Partial<EnvSnapshot> = {}): EnvSnapshot {
	return {
		id,
		createdAt: "2026-11-30T09:15:00Z",
		label: `Snapshot ${id}`,
		specId: null,
		os: { system: "Linux", release: "6.8", version: "", machine: "x86_64", python: "3.13" },
		tools: { node: "v22.11.0", dotnet: "10.0.100", go: null },
		lockfiles: [
			{ name: "pnpm-lock.yaml", sha256: "0123456789abcdef", size: "1 KB" },
			{ name: "uv.lock", sha256: null, size: "2 KB" },
		],
		git: { commit: "deadbeefcafe0123", branch: "develop", remote: "", dirty: ["a.ts", "b.ts"] },
		env: {},
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useEnvSnapshotStore.getState>>) {
	act(() => useEnvSnapshotStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	useEnvSnapshotStore.setState({
		snapshots: [],
		selectedId: null,
		capturing: false,
		exporting: false,
		replayPayload: null,
		lastExportedPath: null,
		error: null,
		...actions,
	});
});

describe("without a project", () => {
	it("asks for one and loads nothing", () => {
		render(<EnvSnapshotView />);

		expect(screen.getByText(tr("noProject"))).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("capture") })).toBeNull();
		expect(actions.load).not.toHaveBeenCalled();
	});
});

describe("the snapshot history", () => {
	it("loads the project's snapshots and says when there is none", () => {
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(actions.load).toHaveBeenCalledWith("/repo");
		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
		expect(screen.getByText(tr("selectPrompt"))).toBeTruthy();
	});

	it("lists each snapshot with its date and commit, and selects one", () => {
		setStore({
			snapshots: [
				snapshot("s1"),
				snapshot("s2", { label: "", git: { commit: "", branch: "main", remote: "", dirty: [] } }),
			],
			selectedId: "s1",
		});
		render(<EnvSnapshotView projectPath="/repo" />);

		const first = screen.getAllByText("Snapshot s1")[0].closest("button") as HTMLElement;
		expect(first.getAttribute("data-active")).toBe("true");
		expect(within(first).getByText("develop @ deadbeef")).toBeTruthy();
		expect(within(first).getByText(formatAppDateTime("2026-11-30T09:15:00Z"))).toBeTruthy();
		const second = screen.getByText("s2").closest("button") as HTMLElement;
		expect(second.getAttribute("data-active")).toBeNull();
		expect(within(second).getByText("main @ —")).toBeTruthy();

		fireEvent.click(second);
		expect(actions.select).toHaveBeenCalledWith("s2");
	});

	it("shows a load or capture failure", () => {
		setStore({ error: "Error: backend down" });
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe("Error: backend down");
	});
});

describe("capturing a snapshot", () => {
	it("captures with the label typed, then clears it", () => {
		render(<EnvSnapshotView projectPath="/repo" />);

		const field = screen.getByRole("textbox", { name: tr("labelField") }) as HTMLInputElement;
		fireEvent.change(field, { target: { value: "  before upgrade  " } });
		fireEvent.click(screen.getByRole("button", { name: tr("capture") }));

		expect(actions.capture).toHaveBeenCalledWith("/repo", { label: "before upgrade" });
		expect(field.value).toBe("");
	});

	it("captures without a label when none is typed, and waits while capturing", () => {
		const { rerender } = render(<EnvSnapshotView projectPath="/repo" />);
		fireEvent.click(screen.getByRole("button", { name: tr("capture") }));
		expect(actions.capture).toHaveBeenCalledWith("/repo", { label: undefined });

		setStore({ capturing: true });
		rerender(<EnvSnapshotView projectPath="/repo" />);
		expect(screen.getByRole("button", { name: tr("capturing") })).toHaveProperty("disabled", true);
	});
});

describe("the selected snapshot", () => {
	it("shows its system, commit, modified files, toolchains and lockfiles", () => {
		setStore({ snapshots: [snapshot("s1")], selectedId: "s1" });
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByText("Linux 6.8")).toBeTruthy();
		expect(screen.getByText("deadbeefcafe")).toBeTruthy();
		expect(screen.getByText(tr("dirtyCount", { count: 2 }))).toBeTruthy();
		expect(screen.getByText("node")).toBeTruthy();
		expect(screen.getByTitle("10.0.100")).toBeTruthy();
		expect(screen.queryByText("go")).toBeNull();
		expect(screen.getByText("pnpm-lock.yaml").nextElementSibling?.textContent).toBe("0123456789ab");
		expect(screen.getByText("uv.lock").nextElementSibling?.textContent).toBe("—");
	});

	it("says when no toolchain, lockfile or modified file was found", () => {
		setStore({
			snapshots: [
				snapshot("s1", {
					tools: { node: null },
					lockfiles: [],
					git: { commit: "", branch: "main", remote: "", dirty: [] },
				}),
			],
			selectedId: "s1",
		});
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByText(tr("noTools"))).toBeTruthy();
		expect(screen.getByText(tr("noLockfiles"))).toBeTruthy();
		expect(screen.queryByText(tr("dirtyCount", { count: 0 }))).toBeNull();
		expect(screen.getAllByText("—").length).toBeGreaterThan(0);
	});

	it("titles an unlabelled snapshot with its id", () => {
		setStore({ snapshots: [snapshot("s9", { label: "" })], selectedId: "s9" });
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getAllByText("s9")).toHaveLength(2);
	});
});

describe("replaying a snapshot", () => {
	it("previews and exports in the format chosen, with its description", () => {
		setStore({ snapshots: [snapshot("s1")], selectedId: "s1" });
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByText(tr("formats.docker.description"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("preview") }));
		expect(actions.replay).toHaveBeenCalledWith("/repo", "s1", "dockerfile");

		fireEvent.click(screen.getByRole("tab", { name: tr("formats.nix.label") }));
		expect(screen.getByText(tr("formats.nix.description"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("export") }));
		expect(actions.exportSnapshot).toHaveBeenCalledWith("/repo", "s1", "nix");
	});

	it("waits while exporting, then says where the file went", () => {
		setStore({ snapshots: [snapshot("s1")], selectedId: "s1", exporting: true });
		const { rerender } = render(<EnvSnapshotView projectPath="/repo" />);
		expect(screen.getByRole("button", { name: tr("exporting") })).toHaveProperty("disabled", true);

		setStore({ exporting: false, lastExportedPath: "/repo/Dockerfile.snapshot" });
		rerender(<EnvSnapshotView projectPath="/repo" />);
		expect(screen.getByText("/repo/Dockerfile.snapshot").parentElement?.textContent).toContain(tr("exportedTo"));
	});

	it("shows the previewed payload under its format's name and copies it", () => {
		setStore({
			snapshots: [snapshot("s1")],
			selectedId: "s1",
			replayPayload: { snapId: "s1", format: "script", payload: "#!/bin/bash\nnode --version" },
		});
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByText(/node --version/)).toBeTruthy();
		expect(screen.getByText(tr("formats.script.label"), { selector: ".wp-kicker" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("copy") }));
		expect(writeText).toHaveBeenCalledWith("#!/bin/bash\nnode --version");
	});

	it("names a payload format it does not know as it came", () => {
		setStore({
			snapshots: [snapshot("s1")],
			selectedId: "s1",
			replayPayload: { snapId: "s1", format: "podman" as never, payload: "FROM x" },
		});
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByText("podman")).toBeTruthy();
	});

	it("hides a payload previewed for another snapshot", () => {
		setStore({
			snapshots: [snapshot("s1")],
			selectedId: "s1",
			replayPayload: { snapId: "s0", format: "nix", payload: "mkShell {}" },
		});
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.queryByText("mkShell {}")).toBeNull();
		expect(screen.queryByRole("button", { name: tr("copy") })).toBeNull();
	});

	it("is translated", async () => {
		setStore({ snapshots: [snapshot("s1")], selectedId: "s1" });
		await act(() => i18n.changeLanguage("fr"));
		render(<EnvSnapshotView projectPath="/repo" />);

		expect(screen.getByRole("button", { name: tr("capture") })).toBeTruthy();
		expect(tr("capture")).not.toBe(i18n.getFixedT("en")("envSnapshot:capture"));
	});
});
