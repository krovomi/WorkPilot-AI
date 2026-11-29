/**
 * The browser preview runs the renderer without Electron on these stand-ins.
 * Each call answers like the main process would (an IPC result whose
 * `success` is a boolean), each listener hands back a cleanup, and nothing
 * throws into the page.
 */
import { describe, expect, it, vi } from "vitest";
import {
	changelogMock,
	claudeProfileMock,
	contextMock,
	insightsMock,
	integrationMock,
	mockInsightsSessions,
	mockTasks,
	projectMock,
	roadmapMock,
	settingsMock,
	taskMock,
	terminalMock,
	workspaceMock,
} from "..";

type Mock = Record<string, (...args: unknown[]) => unknown>;
const MOCKS: Record<string, Mock> = {
	changelogMock,
	claudeProfileMock,
	contextMock,
	insightsMock,
	integrationMock,
	projectMock,
	roadmapMock,
	settingsMock,
	taskMock,
	terminalMock,
	workspaceMock,
} as unknown as Record<string, Mock>;

const calls = Object.entries(MOCKS).flatMap(([mock, api]) =>
	Object.keys(api)
		.filter((name) => typeof api[name] === "function")
		.map((name) => [mock, name] as const),
);
const ARGS = ["mock-project-1", {}, {}, {}];
// Covered one by one below: they ask the person through `prompt`, or read a task list.
const OWN_TESTS = new Set(["projectMock.selectDirectory", "projectMock.selectFiles", "changelogMock.getChangelogDoneTasks"]);

describe.each(calls.filter(([, name]) => /^on[A-Z]/.test(name)))("%s.%s", (mock, name) => {
	it("hands back a cleanup that can be called", () => {
		const stop = MOCKS[mock][name](vi.fn());
		expect(stop).toBeTypeOf("function");
		expect(() => (stop as () => void)()).not.toThrow();
	});
});

describe.each(calls.filter(([mock, name]) => !/^on[A-Z]/.test(name) && !OWN_TESTS.has(`${mock}.${name}`)))("%s.%s", (mock, name) => {
	it("answers like the main process, without throwing", async () => {
		const result = await MOCKS[mock][name](...ARGS);
		if (result && typeof result === "object" && "success" in result) {
			expect((result as { success: unknown }).success).toBeTypeOf("boolean");
		}
	});
});

describe("calls that read their input", () => {
	it("asks for a folder and files through the browser prompt", async () => {
		const prompt = vi.fn().mockReturnValueOnce("/demo/app").mockReturnValueOnce("/a.ts\n\n /b.ts \n").mockReturnValueOnce(null);
		vi.stubGlobal("prompt", prompt);
		expect(await projectMock.selectDirectory()).toBe("/demo/app");
		expect(await projectMock.selectFiles()).toEqual(["/a.ts", "/b.ts"]);
		expect(await projectMock.selectFiles()).toEqual([]);
		vi.unstubAllGlobals();
	});

	it("lists the done tasks it is given, or the demo ones", async () => {
		const given = [
			{ ...mockTasks[0], id: "x1", status: "done" },
			{ ...mockTasks[0], id: "x2", status: "backlog" },
		] as never;
		const listed = await changelogMock.getChangelogDoneTasks("p", given);
		expect(listed.data.map((t: { id: string }) => t.id)).toEqual(["x1"]);
		const demo = await changelogMock.getChangelogDoneTasks("p");
		expect(demo.data).toHaveLength(mockTasks.filter((t) => t.status === "done").length);
	});

	it("lists only the tasks of the asked project", async () => {
		const { data } = await taskMock.getTasks("mock-project-1");
		expect(data.length).toBeGreaterThan(0);
		expect(data.every((t) => t.projectId === "mock-project-1")).toBe(true);
	});
});

describe("demo insights sessions", () => {
	it("switch to, rename and delete a session that exists, and refuse one that does not", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const [first] = mockInsightsSessions;
		expect(await insightsMock.switchInsightsSession("p", first.id)).toMatchObject({ success: true, data: { id: first.id } });
		expect(await insightsMock.switchInsightsSession("p", "gone")).toEqual({ success: false, error: "Session not found" });
		await insightsMock.renameInsightsSession("p", first.id, "Renamed");
		expect(first.title).toBe("Renamed");
		const before = mockInsightsSessions.length;
		await insightsMock.deleteInsightsSession("p", first.id);
		expect(mockInsightsSessions).toHaveLength(before - 1);
		warn.mockRestore();
	});
});

describe("demo project", () => {
	it("is named after its folder, and a remote falls back to origin", async () => {
		expect((await projectMock.addProject("/work/shop")).data.name).toBe("shop");
		expect((await projectMock.addProject("/")).data.name).toBe("new-project");
		expect((await projectMock.setGitRemote("/p", "", "")).data).toMatchObject({ remoteName: "origin", remoteUrl: undefined });
		expect((await projectMock.setGitRemote("/p", "up", "git@x:y.git")).data).toMatchObject({ remoteName: "up", remoteUrl: "git@x:y.git" });
	});
});
