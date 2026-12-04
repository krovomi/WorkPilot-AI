/**
 * Insights on a server project: what is read from the server's answers
 * (model, messages, tools, malformed rows), and the session actions the app
 * sends (new, delete, rename, model, clear), each refused for an id that is
 * not one.
 */

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const mocks = vi.hoisted(() => ({
	authedFetch: vi.fn(),
	relayServerJob: vi.fn(),
}));

vi.mock("../../server-connection", () => ({ authedFetch: mocks.authedFetch }));
vi.mock("../../server-features", () => ({ relayServerJob: mocks.relayServerJob }));

const project = { id: "p-1", path: "/mirror" } as unknown as Project;
const T = "2026-10-31T10:00:00+00:00";

function row(id: string, extra: Record<string, unknown> = {}) {
	return { id, title: `Talk ${id}`, createdAt: T, updatedAt: T, mine: true, messages: [], ...extra };
}

function events() {
	return { chunk: vi.fn(), status: vi.fn(), error: vi.fn(), sessionUpdated: vi.fn() };
}

const load = () => import("../server-insights");

beforeEach(() => {
	mocks.authedFetch.mockReset();
	mocks.relayServerJob.mockReset();
	vi.resetModules();
});

describe("reading the server's answers", () => {
	it("keeps the model, the messages and the tools it can read, and drops the rest", async () => {
		const { switchServerSession } = await load();
		mocks.authedFetch.mockResolvedValue({
			ok: true,
			data: row("s-1", {
				title: "",
				messageCount: "many",
				createdAt: "not a date",
				modelConfig: { model: "opus" },
				messages: [
					"junk",
					{ role: "system", content: "hidden" },
					{
						role: "assistant",
						content: "Done",
						timestamp: T,
						suggestedTask: { title: "Add 2FA", description: "why", metadata: { category: "security" } },
						toolsUsed: [{ name: "Read", input: "a.ts", timestamp: T }, "junk", { name: "Grep" }],
					},
					{ role: "user", content: 42, suggestedTask: { title: 3 } },
				],
			}),
		});

		const read = await switchServerSession(project, "s-1");
		const conversation = read.data;
		expect(conversation?.title).toBe("New Conversation");
		expect(conversation?.createdAt.getTime()).toBe(0);
		expect(conversation?.modelConfig).toEqual({ profileId: "balanced", model: "opus", thinkingLevel: "medium" });
		expect(conversation?.messages).toHaveLength(2);
		const [answer, question] = conversation?.messages ?? [];
		expect(answer.suggestedTask).toEqual({
			title: "Add 2FA",
			description: "why",
			metadata: { category: "security" },
		});
		expect(answer.toolsUsed).toEqual([
			{ name: "Read", input: "a.ts", timestamp: new Date(T) },
			{ name: "Grep", input: undefined, timestamp: new Date(0) },
		]);
		expect(question).toMatchObject({ role: "user", content: "" });
		expect(question.id).toMatch(/^msg-/);
		expect(question).not.toHaveProperty("suggestedTask");
		expect(question).not.toHaveProperty("toolsUsed");
	});

	it("drops listed rows without a valid id, and answers an empty list for a non-list", async () => {
		const { listServerSessions } = await load();
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: [row("s-1"), row("../x"), null, { id: 5 }] });
		expect((await listServerSessions(project)).data?.map((s) => s.id)).toEqual(["s-1"]);
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: { rows: [] } });
		expect(await listServerSessions(project)).toEqual({ success: true, data: [] });
	});

	it("passes a server refusal on", async () => {
		const { listServerSessions, switchServerSession } = await load();
		mocks.authedFetch.mockResolvedValue({ ok: false, error: "Forbidden" });
		expect(await listServerSessions(project)).toEqual({ success: false, error: "Forbidden" });
		expect(await switchServerSession(project, "s-1")).toEqual({ success: false, error: "Forbidden" });
	});

	it("says so when a conversation it reads is not one", async () => {
		const { switchServerSession } = await load();
		mocks.authedFetch.mockResolvedValue({ ok: true, data: [] });
		expect(await switchServerSession(project, "s-1")).toEqual({
			success: false,
			error: "Unexpected answer from the server",
		});
	});
});

describe("the open conversation", () => {
	it("falls back to the person's latest when the chosen one is gone", async () => {
		const { getServerSession, switchServerSession } = await load();
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: row("s-9") });
		await switchServerSession(project, "s-9");

		mocks.authedFetch.mockImplementation(async (url: string) => {
			if (url.includes("/sessions/s-9")) return { ok: false, error: "Not found" };
			if (url.startsWith("/api/features/insights/sessions?")) return { ok: true, data: [row("s-1")] };
			return { ok: true, data: row("s-1") };
		});
		expect((await getServerSession(project)).data?.id).toBe("s-1");
	});

	it("passes on a failed listing, and has none when every conversation is a teammate's", async () => {
		const { getServerSession } = await load();
		mocks.authedFetch.mockResolvedValueOnce({ ok: false, error: "Offline" });
		expect(await getServerSession(project)).toEqual({ success: false, error: "Offline" });
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: [row("s-2", { mine: false })] });
		expect(await getServerSession(project)).toEqual({ success: true, data: null });
	});
});

describe("session actions", () => {
	it("starts a conversation with the model, and opens it", async () => {
		const { newServerSession, clearServerSession } = await load();
		const config = { profileId: "deep", model: "opus", thinkingLevel: "high" } as never;
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: row("s-3") });
		expect((await newServerSession(project, config)).data?.id).toBe("s-3");
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(
			"/api/features/insights/sessions?project_id=p-1",
			"POST",
			{ modelConfig: config },
		);

		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: {} });
		expect(await clearServerSession(project)).toEqual({ success: true });
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(
			"/api/features/insights/sessions/s-3?project_id=p-1",
			"PATCH",
			{ clear: true },
		);
	});

	it("starts one without a model, and reports a refusal or an odd answer", async () => {
		const { newServerSession } = await load();
		mocks.authedFetch.mockResolvedValueOnce({ ok: false, error: "Quota" });
		expect(await newServerSession(project)).toEqual({ success: false, error: "Quota" });
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(expect.any(String), "POST", {});
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: null });
		expect(await newServerSession(project)).toEqual({ success: false, error: "Unexpected answer from the server" });
	});

	it("has nothing to clear without an open conversation", async () => {
		const { clearServerSession } = await load();
		expect(await clearServerSession(project)).toEqual({ success: true });
		expect(mocks.authedFetch).not.toHaveBeenCalled();
	});

	it("deletes a conversation, and closes it when it was the open one", async () => {
		const { deleteServerSession, switchServerSession, clearServerSession } = await load();
		mocks.authedFetch.mockResolvedValue({ ok: true, data: row("s-1") });
		await switchServerSession(project, "s-1");
		expect(await deleteServerSession(project, "s-2")).toEqual({ success: true });
		expect(await deleteServerSession(project, "s-1")).toEqual({ success: true });
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(
			"/api/features/insights/sessions/s-1?project_id=p-1",
			"DELETE",
		);
		mocks.authedFetch.mockClear();
		await clearServerSession(project);
		expect(mocks.authedFetch).not.toHaveBeenCalled();

		mocks.authedFetch.mockResolvedValueOnce({ ok: false, error: "Not yours" });
		expect(await deleteServerSession(project, "s-1")).toEqual({ success: false, error: "Not yours" });
	});

	it("renames with a trimmed title and changes the model", async () => {
		const { renameServerSession, updateServerModelConfig } = await load();
		mocks.authedFetch.mockResolvedValue({ ok: true, data: {} });
		expect(await renameServerSession(project, "s-1", "  Payments  ")).toEqual({ success: true });
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(expect.stringContaining("/s-1?"), "PATCH", {
			title: "Payments",
		});
		const config = { model: "haiku" } as never;
		expect(await updateServerModelConfig(project, "s-1", config)).toEqual({ success: true });
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(expect.any(String), "PATCH", { modelConfig: config });

		mocks.authedFetch.mockResolvedValueOnce({ ok: false, error: "Read only" });
		expect(await renameServerSession(project, "s-1", "x")).toEqual({ success: false, error: "Read only" });
	});

	it.each([
		["an empty title", "s-1", "   "],
		["a title too long", "s-1", "t".repeat(201)],
		["a title that is not text", "s-1", 42],
	])("refuses %s", async (_label, id, title) => {
		const { renameServerSession } = await load();
		expect(await renameServerSession(project, id, title)).toEqual({ success: false, error: "Invalid title" });
		expect(mocks.authedFetch).not.toHaveBeenCalled();
	});

	it.each(["../admin", "", 7, "a/b"])("never sends an action for the id %j", async (id) => {
		const { deleteServerSession, renameServerSession, updateServerModelConfig } = await load();
		const refused = { success: false, error: "Conversation not found" };
		expect(await deleteServerSession(project, id)).toEqual(refused);
		expect(await renameServerSession(project, id, "x")).toEqual(refused);
		expect(await updateServerModelConfig(project, id, {} as never)).toEqual(refused);
		expect(mocks.authedFetch).not.toHaveBeenCalled();
	});
});

describe("askServer", () => {
	it.each([
		["an empty question", "   "],
		["a question too long", "q".repeat(20_001)],
	])("refuses %s", async (_label, question) => {
		const { askServer } = await load();
		const ev = events();
		await askServer(project, question, undefined, ev);
		expect(ev.error).toHaveBeenCalledWith("Invalid message");
	});

	it("starts a conversation when the person has none, then asks in it", async () => {
		const { askServer } = await load();
		const job = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
		mocks.relayServerJob.mockReturnValue(job);
		mocks.authedFetch.mockImplementation(async (url: string, method: string) => {
			if (method === "GET" && url.startsWith("/api/features/insights/sessions?")) return { ok: true, data: [] };
			if (method === "POST" && url.includes("/s-5/messages")) {
				return { ok: true, data: { job: { id: "job-1" } } };
			}
			if (method === "POST") return { ok: true, data: row("s-5") };
			return { ok: true, data: row("s-5") };
		});
		const ev = events();
		const asked = askServer(project, "Why?", { model: "custom-model", thinkingLevel: "low" } as never, ev);
		await vi.waitFor(() => expect(mocks.relayServerJob).toHaveBeenCalled());
		expect(mocks.authedFetch).toHaveBeenCalledWith(
			"/api/features/insights/sessions/s-5/messages?project_id=p-1",
			"POST",
			{ message: "Why?", model: "custom-model", thinking_level: "low" },
		);
		// No session in the answer: nothing to show before the job runs.
		expect(ev.sessionUpdated).not.toHaveBeenCalled();
		job.emit("exit", null);
		await asked;
		expect(ev.status).toHaveBeenLastCalledWith({ phase: "idle" });
	});

	it("reports that the server could not open a conversation", async () => {
		const { askServer } = await load();
		mocks.authedFetch.mockResolvedValueOnce({ ok: true, data: [] }).mockResolvedValueOnce({ ok: false, error: "Down" });
		const ev = events();
		await askServer(project, "Why?", undefined, ev);
		expect(ev.error).toHaveBeenCalledWith("Down");
	});

	it("reports a server that answers without a job", async () => {
		const { askServer } = await load();
		mocks.authedFetch.mockImplementation(async (_url: string, method: string) =>
			method === "GET" && _url.includes("sessions?") ? { ok: true, data: [row("s-1")] } : method === "GET" ? { ok: true, data: row("s-1") } : { ok: true, data: {} },
		);
		const ev = events();
		await askServer(project, "Why?", undefined, ev);
		expect(ev.error).toHaveBeenCalledWith("Unexpected answer from the server");
		expect(mocks.authedFetch).toHaveBeenLastCalledWith(expect.stringContaining("/messages"), "POST", { message: "Why?" });
	});
});
