/**
 * The two per-task docintel stores (attachment drafts, visual QA): nothing is
 * asked for a task that cannot be addressed, a newer request replaces the one
 * in flight (whose late answer is dropped), a failure keeps the last data, and
 * clearing a task cancels what it waits for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
	fetchDocintelDrafts: vi.fn(),
	extractDocintelDrafts: vi.fn(),
	decideDocintelDrafts: vi.fn(),
	convertWhiteboard: vi.fn(),
	fetchVisualQa: vi.fn(),
	runVisualQa: vi.fn(),
	saveCapture: vi.fn(),
}));
vi.mock("../../lib/agent-tools-api", () => calls);

import { useDocintelDraftsStore } from "../docintel-drafts-store";
import { useDocintelVisualStore } from "../docintel-visual-store";

const query = { projectDir: "/repo", specId: "001-a" };
const nowhere = { projectDir: "/repo" };

/** A call whose answer the test gives later; it records the signal it got. */
function deferred() {
	let resolve: (v: unknown) => void = () => undefined;
	const signals: AbortSignal[] = [];
	const fn = (...args: unknown[]) => {
		signals.push(args[args.length - 1] as AbortSignal);
		return new Promise((r) => {
			resolve = r;
		});
	};
	return { fn, answer: (v: unknown) => resolve(v), signals };
}

beforeEach(() => {
	for (const fn of Object.values(calls)) fn.mockReset();
	useDocintelDraftsStore.setState({ byTask: {} });
	useDocintelVisualStore.setState({ byTask: {} });
});

describe("attachment drafts", () => {
	const store = () => useDocintelDraftsStore.getState();
	const entry = () => store().byTask.t1;

	it("asks nothing for a task without a spec", async () => {
		await store().load("t1", nowhere);
		await store().extract("t1", nowhere);
		await expect(store().decide("t1", nowhere, {} as never)).resolves.toBeNull();
		await expect(store().convert("t1", nowhere, "a.png")).resolves.toBeNull();
		expect(calls.fetchDocintelDrafts).not.toHaveBeenCalled();
		expect(store().byTask).toEqual({});
	});

	it("loads and extracts drafts, keeping the last ones on a failure", async () => {
		calls.fetchDocintelDrafts.mockResolvedValueOnce({ ok: true, data: { drafts: [1] } });
		await store().load("t1", { specDir: "/repo/.workpilot/specs/001-a" });
		expect(entry()).toMatchObject({ busy: null, data: { drafts: [1] }, error: null });

		calls.extractDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "no attachments" });
		await store().extract("t1", query);
		expect(entry()).toMatchObject({ data: { drafts: [1] }, error: "no attachments" });

		calls.extractDocintelDrafts.mockResolvedValueOnce({ ok: true, data: { drafts: [2] } });
		await store().extract("t1", query);
		expect(entry()).toMatchObject({ data: { drafts: [2] }, error: null });

		calls.fetchDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "gone" });
		await store().load("t2", query);
		expect(store().byTask.t2).toMatchObject({ data: null, error: "gone" });
		calls.extractDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "gone" });
		await store().extract("t3", query);
		expect(store().byTask.t3).toMatchObject({ data: null, error: "gone" });
	});

	it("drops the answer of a request that a newer one replaced", async () => {
		const first = deferred();
		const second = deferred();
		calls.fetchDocintelDrafts.mockImplementationOnce(first.fn).mockImplementationOnce(second.fn);
		const a = store().load("t1", query);
		const b = store().load("t1", query);
		expect(first.signals[0].aborted).toBe(true);
		second.answer({ ok: true, data: { drafts: ["new"] } });
		await b;
		first.answer({ ok: true, data: { drafts: ["old"] } });
		await a;
		expect(entry().data).toEqual({ drafts: ["new"] });

		const late = deferred();
		calls.extractDocintelDrafts.mockImplementationOnce(late.fn);
		const e = store().extract("t1", query);
		store().clear("t1");
		late.answer({ ok: true, data: { drafts: ["late"] } });
		await e;
		expect(store().byTask.t1).toBeUndefined();
	});

	it("leaves the entry busy when its own request was aborted", async () => {
		calls.fetchDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().load("t1", query);
		expect(entry()).toMatchObject({ busy: "loading", error: null });
		calls.extractDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().extract("t1", query);
		expect(entry().busy).toBe("extracting");
	});

	it("decides on drafts and returns the decision", async () => {
		calls.decideDocintelDrafts.mockResolvedValueOnce({
			ok: true,
			data: { drafts: [], decision: { accepted: 2 } },
		});
		await expect(store().decide("t1", query, { accept: ["d1"] } as never)).resolves.toEqual({ accepted: 2 });
		expect(calls.decideDocintelDrafts).toHaveBeenCalledWith(query, { accept: ["d1"] }, expect.any(AbortSignal));
		expect(entry()).toMatchObject({ data: { drafts: [] }, busy: null, error: null });

		calls.decideDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "stale" });
		await expect(store().decide("t1", query, {} as never)).resolves.toBeNull();
		expect(entry().error).toBe("stale");

		calls.decideDocintelDrafts.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await expect(store().decide("t1", query, {} as never)).resolves.toBeNull();
		expect(entry()).toMatchObject({ busy: "deciding", error: null });
	});

	it("converts a whiteboard photo and keeps the result by path", async () => {
		calls.convertWhiteboard.mockResolvedValueOnce({ ok: true, data: { result: { mermaid: "graph" } } });
		await expect(store().convert("t1", query, "a.png")).resolves.toEqual({ mermaid: "graph" });
		calls.convertWhiteboard.mockResolvedValueOnce({ ok: true, data: { result: { mermaid: "b" } } });
		await store().convert("t1", query, "b.png");
		expect(entry().whiteboards).toEqual({ "a.png": { mermaid: "graph" }, "b.png": { mermaid: "b" } });

		calls.convertWhiteboard.mockResolvedValueOnce({ ok: false, error: "unreadable" });
		await expect(store().convert("t1", query, "c.png")).resolves.toBeNull();
		expect(entry().error).toBe("unreadable");
		calls.convertWhiteboard.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().convert("t1", query, "c.png");
		expect(entry()).toMatchObject({ busy: "converting", error: null });
	});

	it("drops a late decision or conversion for a cleared task", async () => {
		const decide = deferred();
		const convert = deferred();
		calls.decideDocintelDrafts.mockImplementationOnce(decide.fn);
		calls.convertWhiteboard.mockImplementationOnce(convert.fn);
		const d = store().decide("t1", query, {} as never);
		store().clear("t1");
		expect(decide.signals[0].aborted).toBe(true);
		decide.answer({ ok: true, data: { decision: { accepted: 1 } } });
		await expect(d).resolves.toBeNull();

		const c = store().convert("t2", query, "a.png");
		store().clear("t2");
		convert.answer({ ok: true, data: { result: {} } });
		await expect(c).resolves.toBeNull();
		expect(store().byTask).toEqual({});
	});

	it("clears a task it never knew without a change", () => {
		const before = store().byTask;
		store().clear("unknown");
		expect(store().byTask).toBe(before);
	});
});

describe("visual QA", () => {
	const store = () => useDocintelVisualStore.getState();
	const entry = () => store().byTask.t1;

	it("asks nothing for a task without a spec", async () => {
		await store().load("t1", nowhere);
		await store().run("t1", nowhere);
		await expect(store().capture("t1", nowhere, {} as never)).resolves.toBeNull();
		expect(calls.fetchVisualQa).not.toHaveBeenCalled();
		expect(calls.saveCapture).not.toHaveBeenCalled();
	});

	it("loads and runs, keeping the last report on a failure", async () => {
		calls.fetchVisualQa.mockResolvedValueOnce({ ok: true, data: { checks: [1] } });
		await store().load("t1", query);
		expect(entry()).toMatchObject({ data: { checks: [1] }, busy: null });
		calls.runVisualQa.mockResolvedValueOnce({ ok: false, error: "no server" });
		await store().run("t1", query);
		expect(entry()).toMatchObject({ data: { checks: [1] }, error: "no server" });
		calls.runVisualQa.mockResolvedValueOnce({ ok: false, error: "no server" });
		await store().run("t2", query);
		expect(store().byTask.t2.data).toBeNull();
	});

	it("leaves the entry busy when its own request was aborted", async () => {
		calls.fetchVisualQa.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().load("t1", query);
		expect(entry().busy).toBe("loading");
		calls.runVisualQa.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await store().run("t1", query);
		expect(entry().busy).toBe("running");
		calls.saveCapture.mockResolvedValueOnce({ ok: false, error: "aborted" });
		await expect(store().capture("t1", query, {} as never)).resolves.toBeNull();
		expect(entry().busy).toBe("capturing");
	});

	it("saves a capture and returns where it went", async () => {
		calls.saveCapture.mockResolvedValueOnce({ ok: true, data: { saved: "shots/home.png", checks: [] } });
		await expect(store().capture("t1", query, { url: "/" } as never)).resolves.toBe("shots/home.png");
		expect(calls.saveCapture).toHaveBeenCalledWith(query, { url: "/" }, expect.any(AbortSignal));
		calls.saveCapture.mockResolvedValueOnce({ ok: true, data: { checks: [] } });
		await expect(store().capture("t1", query, {} as never)).resolves.toBeNull();
		calls.saveCapture.mockResolvedValueOnce({ ok: false, error: "disk full" });
		await expect(store().capture("t1", query, {} as never)).resolves.toBeNull();
		expect(entry().error).toBe("disk full");
	});

	it("drops answers for a replaced request or a cleared task", async () => {
		const first = deferred();
		const runCall = deferred();
		const cap = deferred();
		calls.fetchVisualQa.mockImplementationOnce(first.fn).mockResolvedValueOnce({ ok: true, data: { checks: ["new"] } });
		const a = store().load("t1", query);
		await store().load("t1", query);
		first.answer({ ok: true, data: { checks: ["old"] } });
		await a;
		expect(entry().data).toEqual({ checks: ["new"] });

		calls.runVisualQa.mockImplementationOnce(runCall.fn);
		calls.saveCapture.mockImplementationOnce(cap.fn);
		const r = store().run("t2", query);
		store().clear("t2");
		runCall.answer({ ok: true, data: {} });
		await r;
		const c = store().capture("t3", query, {} as never);
		store().clear("t3");
		cap.answer({ ok: true, data: { saved: "x.png" } });
		await expect(c).resolves.toBeNull();
		expect(Object.keys(store().byTask)).toEqual(["t1"]);
		store().clear("unknown");
		expect(Object.keys(store().byTask)).toEqual(["t1"]);
	});
});
