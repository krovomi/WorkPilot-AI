/** Hermes: a refused decision or persona install says why and leaves nothing half done. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const review = vi.fn();
const install = vi.fn();
vi.mock("../../lib/agent-tools-api", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/agent-tools-api")>()),
	reviewHermesCandidates: (...args: unknown[]) => review(...args),
	installHermesSoul: (...args: unknown[]) => install(...args),
}));

import { useHermesStore } from "../hermes-store";

beforeEach(() => {
	review.mockReset();
	install.mockReset();
	useHermesStore.getState().reset();
});

describe("hermes store failures", () => {
	it("keeps the queue as it was when a decision is refused", async () => {
		review.mockResolvedValue({ ok: false, error: "queue file is gone" });
		await useHermesStore.getState().review(["a.json", "b.json"], "adopt");
		const state = useHermesStore.getState();
		expect(state.error).toBe("queue file is gone");
		expect(state.deciding).toEqual([]);
		expect(state.lastReview).toBeNull();
	});

	it("stops running and names a stopped backend when the persona install gets no answer", async () => {
		install.mockResolvedValue({ ok: false, error: "Failed to fetch", unreachable: true });
		await useHermesStore.getState().installSoul(false);
		const state = useHermesStore.getState();
		expect(state.running).toBe(false);
		expect(state.error).not.toBe("Failed to fetch");
		expect(state.error).toBeTruthy();
		expect(state.lastSoulInstall).toBeNull();
	});
});
