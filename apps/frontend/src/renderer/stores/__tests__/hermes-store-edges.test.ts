/**
 * Hermes store edges: a status read replaced by a forced one does not answer,
 * a cycle is not started twice, an older backend's cycle patches the status
 * it knows, the automatic cycle waits while one runs or where the feature is
 * not offered, and a decision on nothing (or on files already being decided)
 * asks nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({
	fetchHermesStatus: vi.fn(),
	runHermesCycle: vi.fn(),
	reviewHermesCandidates: vi.fn(),
}));
vi.mock("../../lib/agent-tools-api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/agent-tools-api")>()),
	...calls,
}));

import { useHermesStore } from "../hermes-store";

const store = () => useHermesStore.getState();
const status = (adopted: string[]) => ({ adopted, readiness: { installed: true }, pending: 0, stale: 0 });

beforeEach(() => {
	for (const fn of Object.values(calls)) fn.mockReset();
	store().reset();
});

describe("hermes store edges", () => {
	it("drops a status read that a forced read replaced", async () => {
		let answer: (v: unknown) => void = () => undefined;
		calls.fetchHermesStatus
			.mockReturnValueOnce(
				new Promise((r) => {
					answer = r;
				}),
			)
			.mockResolvedValueOnce({ ok: true, data: { status: status(["new"]) } });
		const first = store().load();
		await store().load(true);
		answer({ ok: true, data: { status: status(["old"]) } });
		await first;
		expect(store().status?.adopted).toEqual(["new"]);
	});

	it("runs one cycle at a time", async () => {
		useHermesStore.setState({ running: true });
		await store().runCycle("panel" as never);
		expect(calls.runHermesCycle).not.toHaveBeenCalled();
	});

	it("patches the known status from an older backend's cycle", async () => {
		useHermesStore.setState({ status: status(["a"]) as never });
		calls.runHermesCycle.mockResolvedValueOnce({
			ok: true,
			data: { cycle: { readiness: { installed: true }, pending: 2, stale: 1, ingest: { adopted: ["a", "b"] } } },
		});
		await store().runCycle("panel" as never);
		expect(store().status).toMatchObject({ adopted: ["a", "b"], pending: 2, stale: 1 });

		calls.runHermesCycle.mockResolvedValueOnce({
			ok: true,
			data: { cycle: { readiness: { installed: true }, pending: 0, stale: 0 } },
		});
		await store().runCycle("panel" as never);
		expect(store().status?.adopted).toEqual(["a", "b"]);
	});

	it("does not start the automatic cycle while one runs or where it is not offered", async () => {
		useHermesStore.setState({ running: true });
		await store().autoCycle("panel" as never);
		useHermesStore.setState({ running: false, unavailable: true });
		await store().autoCycle("panel" as never);
		expect(calls.runHermesCycle).not.toHaveBeenCalled();
	});

	it("asks nothing for an empty decision or files already being decided", async () => {
		await store().review([], "adopt" as never);
		useHermesStore.setState({ deciding: ["a.json"] });
		await store().review(["a.json"], "adopt" as never);
		expect(calls.reviewHermesCandidates).not.toHaveBeenCalled();
	});
});
