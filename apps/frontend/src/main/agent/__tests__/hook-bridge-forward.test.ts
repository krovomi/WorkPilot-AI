// @vitest-environment node
/**
 * forwardTaskEventToHooks: a lifecycle event reaches the backend's hooks bus
 * as its trigger type, and a failure to deliver it never reaches the build.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	calls: [] as Array<{ path: string; init: RequestInit; timeout: number }>,
	answer: { success: true } as Record<string, unknown> | Error,
	log: { info: [] as unknown[][], debug: [] as unknown[][] },
}));

vi.mock("../../ipc-handlers/_backend-fetch", () => ({
	backendFetch: (path: string, init: RequestInit, timeout: number) => {
		h.calls.push({ path, init, timeout });
		return h.answer instanceof Error ? Promise.reject(h.answer) : Promise.resolve(h.answer);
	},
}));
vi.mock("../../app-logger", () => ({
	appLog: {
		info: (...args: unknown[]) => h.log.info.push(args),
		debug: (...args: unknown[]) => h.log.debug.push(args),
	},
}));

import { forwardTaskEventToHooks } from "../hook-bridge";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	h.calls = [];
	h.answer = { success: true };
	h.log = { info: [], debug: [] };
});

describe("forwardTaskEventToHooks", () => {
	it("posts a lifecycle event to the hooks bus as its trigger, within five seconds", async () => {
		h.answer = { success: true, hooks_triggered: 2 };
		forwardTaskEventToHooks(
			{ type: "QA_PASSED", taskId: "t1", specId: "001", timestamp: "2026-11-29T10:00:00Z" },
			"p1",
		);
		await flush();
		expect(h.calls).toHaveLength(1);
		const { path, init, timeout } = h.calls[0];
		expect(path).toBe("/api/hooks/emit");
		expect(timeout).toBe(5000);
		expect(init.method).toBe("POST");
		expect(JSON.parse(init.body as string)).toEqual({
			type: "test_passed",
			project_id: "p1",
			source: "task-event",
			data: {
				task_event: "QA_PASSED",
				task_id: "t1",
				spec_id: "001",
				project_id: "p1",
				timestamp: "2026-11-29T10:00:00Z",
			},
		});
		expect(h.log.info[0][0]).toBe("[HookBridge] QA_PASSED -> test_passed fired 2 hook(s)");
	});

	it("falls back to the event's own project id", async () => {
		forwardTaskEventToHooks({ type: "PLANNING_STARTED", projectId: "from-event" });
		await flush();
		const body = JSON.parse(h.calls[0].init.body as string);
		expect(body.project_id).toBe("from-event");
		expect(body.data.project_id).toBe("from-event");
		// No hook fired: nothing worth an info line.
		expect(h.log.info).toEqual([]);
	});

	it("sends nothing for an event no trigger claims", async () => {
		forwardTaskEventToHooks({ type: "ROADMAP_PROGRESS" }, "p1");
		forwardTaskEventToHooks({}, "p1");
		await flush();
		expect(h.calls).toEqual([]);
	});

	it("logs at debug, and goes on, when the bus refuses the event", async () => {
		h.answer = { success: false, error: "backend down" };
		forwardTaskEventToHooks({ type: "QA_FAILED" }, "p1");
		await flush();
		expect(h.log.debug).toEqual([["[HookBridge] QA_FAILED -> test_failed not delivered:", "backend down"]]);
	});

	it("logs at debug, and goes on, when the request fails", async () => {
		const error = new Error("ECONNREFUSED");
		h.answer = error;
		expect(() => forwardTaskEventToHooks({ type: "AUTO_FIX_FAILED" }, "p1")).not.toThrow();
		await flush();
		expect(h.log.debug).toEqual([["[HookBridge] AUTO_FIX_FAILED -> agent_failed failed:", error]]);
	});
});
