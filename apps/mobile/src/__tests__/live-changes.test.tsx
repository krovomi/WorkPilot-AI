import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import type { StreamEvent } from "../board/stream";
import "../i18n";
import { ChangesSection } from "../card/ChangesSection";
import {
	CARD_CHANGES_EVENT,
	type LiveChanges,
	readChangesEvent,
	readLiveChanges,
	readLiveFile,
	readPatch,
} from "../card/live-changes";
import { type LiveChangesState, OFFLINE_POLL_MS, useLiveChanges } from "../card/useLiveChanges";
import type { ProjectSocketHandlers } from "../project/useProjectSocket";

const mockApi = { changesSnapshot: jest.fn() };
jest.mock("../auth/session", () => ({ useApi: () => mockApi }));
const mockSocket = { handlers: null as ProjectSocketHandlers | null, live: false, active: [] as boolean[] };
jest.mock("../project/useProjectSocket", () => ({
	useProjectSocket: (_id: string, active: boolean, handlers: ProjectSocketHandlers) => {
		mockSocket.handlers = handlers;
		mockSocket.active.push(active);
		return { live: mockSocket.live, send: () => false };
	},
}));
jest.mock("../project/useAppActive", () => ({ useAppActive: () => true }));

const FILE = { path: "src/a.ts", status: "modified", additions: 2, deletions: 1, uncommitted: true };
const event = (data: Record<string, unknown>, type = CARD_CHANGES_EVENT): StreamEvent => ({ type, data });

function live(extra: Partial<LiveChanges> = {}): LiveChanges {
	return {
		exists: true,
		files: [
			{ path: "src/a.ts", status: "modified", additions: 2, deletions: 1, uncommitted: true },
			{ path: "src/b.ts", status: "added", additions: 4, deletions: 0, uncommitted: false },
		],
		additions: 6,
		deletions: 1,
		lastChangedPath: "src/a.ts",
		truncated: false,
		failed: false,
		...extra,
	};
}

describe("the server's live list", () => {
	it("is taken field by field", () => {
		expect(readLiveFile({ ...FILE, oldPath: "src/z.ts", binary: true, extra: 1 })).toEqual({
			...FILE,
			oldPath: "src/z.ts",
			binary: true,
		});
		expect(readLiveFile({ path: "x", status: "added", additions: -1, deletions: 2.5 })).toEqual({
			path: "x",
			status: "added",
			additions: 0,
			deletions: 2,
			uncommitted: false,
		});
		expect(readLiveFile({ ...FILE, status: "copied" })).toBeNull();
		expect(readLiveFile({ ...FILE, status: 3 })).toBeNull();
		expect(readLiveFile({ ...FILE, path: "" })).toBeNull();
		expect(readLiveFile({ ...FILE, path: "x".repeat(5000) })).toBeNull();
		expect(readLiveFile([FILE])).toBeNull();
	});

	it("totals what it keeps, and says a cut list and a failed read", () => {
		const read = readLiveChanges({ exists: true, files: [FILE, "junk", { ...FILE, path: "b" }], lastChangedPath: "b" });
		expect(read).toMatchObject({ exists: true, additions: 4, deletions: 2, lastChangedPath: "b", truncated: false, failed: false });
		expect(read?.files).toHaveLength(2);
		expect(readLiveChanges({ exists: true, files: [FILE], lastChangedPath: "gone" })?.lastChangedPath).toBeNull();
		expect(readLiveChanges({ exists: true, truncated: true, error: "Git could not read the changes" })).toMatchObject({
			files: [],
			truncated: true,
			failed: true,
		});
		const many = readLiveChanges({ exists: true, files: Array.from({ length: 1001 }, () => FILE) });
		expect(many?.files).toHaveLength(1000);
		expect(many?.truncated).toBe(true);
		expect(readLiveChanges({ exists: false })?.exists).toBe(false);
		expect(readLiveChanges({ files: [] })).toBeNull();
		expect(readLiveChanges(null)).toBeNull();
	});

	it("reads this card's events only", () => {
		expect(readChangesEvent(event({ spec: "c1", complete: true, snapshot: { exists: true, files: [FILE] } }), "c1")).toMatchObject({
			kind: "list",
			changes: { files: [FILE] },
		});
		expect(readChangesEvent(event({ spec: "c1", complete: false, snapshot: {} }), "c1")).toEqual({ kind: "read" });
		expect(readChangesEvent(event({ spec: "c1", complete: true, snapshot: "junk" }), "c1")).toEqual({ kind: "read" });
		expect(readChangesEvent(event({ spec: "c2", complete: true, snapshot: {} }), "c1")).toBeNull();
		expect(readChangesEvent(event({ spec: "c1" }, "spec_updated"), "c1")).toBeNull();
	});

	it("reads a patch only from a file of the list", () => {
		expect(readPatch({ ...FILE, patch: "+x" })).toBe("+x");
		expect(readPatch({ ...FILE, patch: null })).toBeNull();
		expect(readPatch({ path: "", status: "added", patch: "+x" })).toBeNull();
		expect(readPatch("+x")).toBeNull();
	});
});

describe("useLiveChanges", () => {
	beforeEach(() => {
		mockApi.changesSnapshot.mockReset().mockResolvedValue({ exists: true, files: [FILE] });
		mockSocket.handlers = null;
		mockSocket.live = false;
		mockSocket.active = [];
	});
	afterEach(() => jest.useRealTimers());

	it("reads the list, follows the pushes while an agent works, and reads it again when asked", async () => {
		mockSocket.live = true;
		const { result } = await renderHook(() => useLiveChanges("p1", "c1", true));
		await waitFor(() => expect(result.current.changes?.files).toHaveLength(1));
		expect(result.current.following).toBe(true);
		expect(mockSocket.active.at(-1)).toBe(true);
		expect(mockApi.changesSnapshot).toHaveBeenCalledWith("p1", "c1");

		await act(async () => {
			mockSocket.handlers?.onEvent(
				event({ spec: "c1", complete: true, snapshot: { exists: true, files: [FILE, { ...FILE, path: "b" }] } }),
			);
		});
		expect(result.current.changes?.files).toHaveLength(2);
		const calls = mockApi.changesSnapshot.mock.calls.length;
		await act(async () => {
			mockSocket.handlers?.onEvent(event({ spec: "c1", complete: false }));
			mockSocket.handlers?.onEvent(event({ spec: "c9", complete: false }));
		});
		await waitFor(() => expect(mockApi.changesSnapshot.mock.calls.length).toBe(calls + 1));
		await act(async () => {
			mockSocket.handlers?.onOpen?.();
		});
		await waitFor(() => expect(mockApi.changesSnapshot.mock.calls.length).toBe(calls + 2));
	});

	it("keeps what it shows when the server has no answer, and does not follow an idle card", async () => {
		mockApi.changesSnapshot.mockReset().mockRejectedValueOnce(new Error("not found")).mockResolvedValueOnce("junk");
		const { result, rerender } = await renderHook<LiveChangesState, { working: boolean }>(
			({ working }) => useLiveChanges("p1", "c1", working),
			{
				initialProps: { working: false },
			},
		);
		await waitFor(() => expect(mockApi.changesSnapshot).toHaveBeenCalledTimes(1));
		expect(result.current).toEqual({ changes: null, following: false });
		expect(mockSocket.active.at(-1)).toBe(false);
		await rerender({ working: true });
		expect(mockSocket.active.at(-1)).toBe(true);
		await act(async () => {
			mockSocket.handlers?.onOpen?.();
		});
		await waitFor(() => expect(mockApi.changesSnapshot).toHaveBeenCalledTimes(2));
		expect(result.current.changes).toBeNull();
	});

	it("reads every few seconds while the stream is down", async () => {
		jest.useFakeTimers();
		await renderHook(() => useLiveChanges("p1", "c1", true));
		await act(async () => {
			await Promise.resolve();
		});
		const first = mockApi.changesSnapshot.mock.calls.length;
		await act(async () => {
			jest.advanceTimersByTime(OFFLINE_POLL_MS * 2);
		});
		expect(mockApi.changesSnapshot.mock.calls.length).toBe(first + 2);
	});
});

describe("ChangesSection, live", () => {
	it("marks the file being written and the one that just changed, and says it is live", async () => {
		await render(<ChangesSection changes={null} live={live()} following />);
		expect(screen.getByText("Live")).toBeTruthy();
		expect(screen.getByText("2 files · +6 −1")).toBeTruthy();
		expect(screen.getByText("Being written")).toBeTruthy();
		expect(screen.getByText("Just changed")).toBeTruthy();
	});

	it("asks a file's diff when it is opened, and opens it full screen when the card's changes list it", async () => {
		const onPatch = jest.fn(async (path: string) => (path === "src/a.ts" ? "@@ -1 +1 @@\n+new" : null));
		const onOpenFile = jest.fn();
		await render(
			<ChangesSection
				changes={{ exists: true, files: [{ path: "src/a.ts", status: "modified", additions: 1, deletions: 0, patch: "" }] }}
				live={live()}
				onPatch={onPatch}
				onOpenFile={onOpenFile}
			/>,
		);
		expect(screen.queryByText("Live")).toBeNull();
		await fireEvent.press(screen.getByRole("button", { name: /src\/a\.ts/ }));
		expect(await screen.findByText("+new")).toBeTruthy();
		await fireEvent.press(screen.getByRole("button", { name: /full screen|Open/i }));
		expect(onOpenFile).toHaveBeenCalledWith(0);
		await fireEvent.press(screen.getByRole("button", { name: /src\/b\.ts/ }));
		expect(await screen.findByText(/No diff to show/)).toBeTruthy();
		expect(screen.queryByRole("button", { name: /full screen|Open/i })).toBeNull();
	});

	it("shows no diff when it cannot be read, or nothing asks it", async () => {
		const failing = jest.fn(async () => {
			throw new Error("gone");
		});
		const view = await render(<ChangesSection changes={null} live={live()} onPatch={failing} />);
		await fireEvent.press(screen.getByRole("button", { name: /src\/a\.ts/ }));
		expect(await screen.findByText(/No diff to show/)).toBeTruthy();
		await view.unmount();

		await render(<ChangesSection changes={null} live={live()} />);
		await fireEvent.press(screen.getByRole("button", { name: /src\/b\.ts/ }));
		expect(screen.getByText(/No diff to show/)).toBeTruthy();
	});

	it("drops a late diff of a file closed meanwhile", async () => {
		let resolve: (patch: string) => void = () => {};
		const onPatch = jest.fn(() => new Promise<string>((r) => (resolve = r)));
		await render(<ChangesSection changes={null} live={live()} onPatch={onPatch} />);
		const row = screen.getByRole("button", { name: /src\/a\.ts/ });
		await fireEvent.press(row);
		expect(screen.getByText("Loading…")).toBeTruthy();
		await fireEvent.press(row);
		await act(async () => resolve("+late"));
		expect(screen.queryByText("+late")).toBeNull();
	});

	it("says a failed read, a cut list and the files past the first fifty", async () => {
		const files = Array.from({ length: 52 }, (_, i) => ({
			path: `f${i}.ts`,
			status: "added" as const,
			additions: 1,
			deletions: 0,
			uncommitted: false,
		}));
		await render(
			<ChangesSection changes={null} live={live({ files, lastChangedPath: "f0.ts", failed: true, truncated: true })} />,
		);
		expect(screen.getByText("The server could not read this card's changes.")).toBeTruthy();
		expect(screen.getByText("Only the first files are listed.")).toBeTruthy();
		expect(screen.getByText("2 more files")).toBeTruthy();
		expect(screen.getByText("Just changed")).toBeTruthy();
		expect(screen.queryByText("Being written")).toBeNull();
	});

	it("leaves a card without a workspace to its changes", async () => {
		await render(<ChangesSection changes={{ exists: false, files: [] }} live={live({ exists: false, files: [] })} />);
		expect(screen.getByText("No build workspace yet.")).toBeTruthy();
	});
});
