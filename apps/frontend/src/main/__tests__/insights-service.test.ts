/**
 * The Insights chat over real session files in a temp project: a message
 * opens a conversation titled after it, the answer is kept with its suggested
 * task and tools, the runner's events reach the page, and the session list,
 * switch, rename, clear and delete act on the files. The Python runner is a
 * stand-in (its own tests are in insights/__tests__).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	source: "/backend" as string | null,
	configured: [] as unknown[][],
	executor: null as unknown as {
		cancelSession: ReturnType<typeof vi.fn>;
		execute: ReturnType<typeof vi.fn>;
		emit: (event: string, ...args: unknown[]) => boolean;
	},
}));

vi.mock("../insights/config", () => ({
	InsightsConfig: class {
		configure(...args: unknown[]) {
			h.configured.push(args);
		}
		getAutoBuildSourcePath() {
			return h.source;
		}
	},
}));

vi.mock("../insights/insights-executor", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	return {
		InsightsExecutor: class extends Emitter {
			cancelSession = vi.fn(() => false);
			execute = vi.fn();
			constructor() {
				super();
				h.executor = this as never;
			}
		},
	};
});

import { InsightsService, insightsService } from "../insights-service";

let project: string;
let service: InsightsService;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "insights-service-"));
	h.source = "/backend";
	h.configured = [];
	service = new InsightsService();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(project, { recursive: true, force: true });
});

describe("sending a message", () => {
	it("opens a conversation titled after it and keeps the answer with its task and tools", async () => {
		h.executor.execute.mockResolvedValueOnce({
			fullResponse: "Here is how auth works.",
			suggestedTask: { title: "Add tests", description: "d" },
			toolsUsed: [{ name: "Read" }],
		});
		const updated: unknown[] = [];
		service.on("session-updated", (projectId, session) => updated.push([projectId, session]));
		const question = "How does the authentication of the server mode work, end to end?";

		await service.sendMessage("p1", project, question, { model: "sonnet" } as never);

		expect(h.executor.cancelSession).toHaveBeenCalledWith("p1");
		const [, args] = [null, h.executor.execute.mock.calls[0]];
		expect(args.slice(0, 4)).toEqual(["p1", project, question, [{ role: "user", content: question }]]);
		expect(args[4]).toEqual({ model: "sonnet" });
		expect(args[5]).toBeUndefined();

		const session = service.loadSession("p1", project);
		expect(session?.title).toBe(`${question.slice(0, 50)}...`);
		expect(session?.messages.map((m) => [m.role, m.content, m.suggestedTask?.title, m.toolsUsed?.length])).toEqual([
			["user", question, undefined, undefined],
			["assistant", "Here is how auth works.", "Add tests", 1],
		]);
		expect(updated).toEqual([["p1", session]]);
		expect(service.listSessions(project)).toHaveLength(1);
	});

	it("keeps the conversation going, in learning mode when the session asks for it", async () => {
		const session = service.createNewSession("p1", project);
		session.learningModeConfig = { enabled: true, explanationLevel: "beginner" } as never;
		session.modelConfig = { model: "haiku" } as never;
		h.executor.execute.mockResolvedValue({ fullResponse: "one", toolsUsed: [] });
		await service.sendMessage("p1", project, "first");
		await service.sendMessage("p1", project, "second");

		const second = h.executor.execute.mock.calls[1];
		expect(second[3]).toEqual([
			{ role: "user", content: "first" },
			{ role: "assistant", content: "one" },
			{ role: "user", content: "second" },
		]);
		expect(second[4]).toEqual({ model: "haiku" });
		expect(second[5]).toEqual({ enabled: true, level: "beginner" });
		const saved = service.loadSession("p1", project);
		expect(saved?.title).toBe("first");
		expect(saved?.messages[1].toolsUsed).toBeUndefined();
	});

	it("keeps the question when the runner fails, and says so when the backend is missing", async () => {
		h.executor.execute.mockRejectedValueOnce(new Error("runner crashed"));
		await service.sendMessage("p1", project, "why?");
		expect(service.loadSession("p1", project)?.messages.map((m) => m.role)).toEqual(["user"]);
		expect(console.error).toHaveBeenCalledWith("[InsightsService] Error executing insights:", expect.any(Error));

		h.source = null;
		const errors: unknown[] = [];
		service.on("error", (...args) => errors.push(args));
		await service.sendMessage("p1", project, "again");
		expect(errors).toEqual([["p1", "WorkPilot AI source not found"]]);
	});
});

it("passes the runner's events on to the page", () => {
	const seen: unknown[] = [];
	for (const event of ["status", "stream-chunk", "error", "sdk-rate-limit"]) {
		service.on(event, (...args) => seen.push([event, ...args]));
	}
	h.executor.emit("status", "p1", { phase: "thinking" });
	h.executor.emit("stream-chunk", "p1", { type: "text", content: "hi" });
	h.executor.emit("error", "p1", "boom");
	h.executor.emit("sdk-rate-limit", { profileId: "a" });
	expect(seen).toEqual([
		["status", "p1", { phase: "thinking" }],
		["stream-chunk", "p1", { type: "text", content: "hi" }],
		["error", "p1", "boom"],
		["sdk-rate-limit", { profileId: "a" }],
	]);
});

describe("the sessions", () => {
	it("are switched, renamed, given a model, cleared and deleted on disk", async () => {
		service.configure("/py", "/backend");
		expect(h.configured).toEqual([["/py", "/backend"]]);

		let now = Date.now();
		vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
		const first = service.createNewSession("p1", project);
		const second = service.createNewSession("p1", project);
		expect(service.listSessions(project).map((s) => s.id).sort()).toEqual([first.id, second.id].sort());

		expect(service.switchSession("p1", project, first.id)?.id).toBe(first.id);
		const elsewhere = service.createNewSession("p2", project);
		expect(service.renameSession(project, first.id, "Auth questions")).toBe(true);
		expect(service.loadSession("p2", project)).toMatchObject({ id: elsewhere.id, title: "New Conversation" });
		expect(service.updateSessionModelConfig(project, first.id, { model: "opus" } as never)).toBe(true);
		const renamed = service.loadSession("p1", project);
		expect(renamed?.title).toBe("Auth questions");
		expect(renamed?.modelConfig).toEqual({ model: "opus" });

		h.executor.execute.mockResolvedValueOnce({ fullResponse: "ok", toolsUsed: [] });
		await service.sendMessage("p1", project, "and the tokens?");
		expect(service.listSessions(project).find((s) => s.id === first.id)?.title).toBe("Auth questions");
		expect(service.renameSession(project, "session-gone", "x")).toBe(false);
		expect(service.updateSessionModelConfig(project, "session-gone", { model: "opus" } as never)).toBe(false);

		service.clearSession("p1", project);
		expect(service.loadSession("p1", project)?.messages ?? []).toEqual([]);
		expect(service.deleteSession("p1", project, second.id)).toBe(true);
		expect(service.listSessions(project).map((s) => s.id)).not.toContain(second.id);
	});
});

it("exports a shared instance", () => {
	expect(insightsService).toBeInstanceOf(InsightsService);
	expect(insightsService).toBeInstanceOf(EventEmitter);
});
