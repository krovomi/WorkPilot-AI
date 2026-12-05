/**
 * @vitest-environment node
 *
 * Azure DevOps' side of a linked card: the work item read by its number, the
 * discussion comment written and removed, all by the Azure DevOps runner with
 * the project's settings.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const env = vi.hoisted(() => ({ vars: {} as Record<string, string>, throws: false }));
const runner = vi.hoisted(() => vi.fn());

vi.mock("../../project-env-file", () => ({
	readProjectEnv: () => {
		if (env.throws) throw new Error("unreadable");
		return env.vars;
	},
}));
vi.mock("../../ipc-handlers/azure-devops-handlers", () => ({
	readConfig: () => ({
		pat: env.vars.AZURE_DEVOPS_PAT || undefined,
		orgUrl: env.vars.AZURE_DEVOPS_ORG_URL || undefined,
		projectName: env.vars.AZURE_DEVOPS_PROJECT || undefined,
	}),
	call: runner,
}));

import { TrackerLinkError } from "../adapter";
import { azureDevOpsAdapter, defaultAzureDevOpsAdapterDeps } from "../azure-devops-adapter";

const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;
const ON = {
	AZURE_DEVOPS_ENABLED: "true",
	AZURE_DEVOPS_ORG_URL: "https://dev.azure.com/acme",
	AZURE_DEVOPS_PAT: "pat-test-0000", // pragma: allowlist secret
	AZURE_DEVOPS_PROJECT: "Shop",
};

beforeEach(() => {
	env.vars = { ...ON };
	env.throws = false;
	runner.mockReset();
});

describe("whether a project has Azure DevOps", () => {
	it("needs it switched on with an organization and a token, in a project with its settings folder", () => {
		const ado = azureDevOpsAdapter();
		expect(ado.kind).toBe("azure-devops");
		expect(ado.available(project)).toBe(true);
		env.vars = { ...ON, AZURE_DEVOPS_ENABLED: " TRUE " };
		expect(ado.available(project)).toBe(true);
		env.vars = { ...ON, AZURE_DEVOPS_ENABLED: "false" };
		expect(ado.available(project)).toBe(false);
		env.vars = { ...ON, AZURE_DEVOPS_PAT: "" };
		expect(ado.available(project)).toBe(false);
		env.vars = { ...ON, AZURE_DEVOPS_ORG_URL: "" };
		expect(ado.available(project)).toBe(false);
		env.vars = {};
		expect(ado.available(project)).toBe(false);
		env.vars = { ...ON };
		env.throws = true;
		expect(ado.available(project)).toBe(false);
		expect(ado.available({ ...project, autoBuildPath: undefined } as unknown as Project)).toBe(false);
	});
});

describe("the runner calls", () => {
	it("run with the project's settings, and not at all without Azure DevOps", async () => {
		runner.mockResolvedValue({ id: 42 });
		await defaultAzureDevOpsAdapterDeps.call(project, "get_work_item", { work_item_id: 42 });
		expect(runner).toHaveBeenCalledWith(
			project,
			{ pat: ON.AZURE_DEVOPS_PAT, orgUrl: ON.AZURE_DEVOPS_ORG_URL, projectName: "Shop" },
			"get_work_item",
			{ work_item_id: 42 },
		);
		runner.mockClear();
		env.vars = { ...ON, AZURE_DEVOPS_ENABLED: "false" };
		await expect(defaultAzureDevOpsAdapterDeps.call(project, "get_work_item", {})).rejects.toMatchObject({
			code: "TRACKER_NOT_CONFIGURED",
		});
		expect(runner).not.toHaveBeenCalled();
	});
});

describe("the work item read by its number", () => {
	it("becomes a ticket of the model, with the page people open", async () => {
		runner.mockResolvedValue({
			id: 42,
			title: "Checkout fails",
			state: "Active",
			workItemType: "Bug",
			url: "https://dev.azure.com/acme/_apis/wit/workItems/42",
			webUrl: "https://dev.azure.com/acme/Shop/_workitems/edit/42",
		});
		expect(await azureDevOpsAdapter().lookup(project, "42")).toEqual({
			tracker: "azure-devops",
			key: "42",
			url: "https://dev.azure.com/acme/Shop/_workitems/edit/42",
			title: "Checkout fails",
			state: "Active",
			type: "Bug",
		});
		expect(runner).toHaveBeenCalledWith(project, expect.anything(), "get_work_item", { work_item_id: 42 });
	});

	it("keeps no address that is not a web page, never the REST one, and fills what Azure DevOps left out", async () => {
		runner.mockResolvedValue({ id: "x", url: "https://dev.azure.com/acme/_apis/wit/workItems/7", webUrl: "javascript:alert(1)", title: 3, state: "" });
		expect(await azureDevOpsAdapter().lookup(project, "7")).toEqual({
			tracker: "azure-devops",
			key: "7",
			url: "",
			title: "",
			state: undefined,
			type: undefined,
		});
		runner.mockResolvedValue(null);
		expect((await azureDevOpsAdapter().lookup(project, "8")).key).toBe("8");
	});
});

describe("a work item Azure DevOps does not have", () => {
	it("is named by the model's code; any other failure keeps Azure DevOps' words", async () => {
		runner.mockRejectedValue(new Error("Work item 999 not found in project 'Shop'."));
		await expect(azureDevOpsAdapter().lookup(project, "999")).rejects.toMatchObject({
			code: "TRACKER_TICKET_NOT_FOUND",
		});
		const denied = new Error("TF400813: not authorized");
		runner.mockRejectedValue(denied);
		await expect(azureDevOpsAdapter().lookup(project, "999")).rejects.toBe(denied);
		runner.mockRejectedValue("text");
		await expect(azureDevOpsAdapter().lookup(project, "999")).rejects.toBe("text");
	});
});

describe("the comment naming the card", () => {
	it("is written by the runner and named by its id", async () => {
		const call = vi.fn().mockResolvedValue({ id: "50" });
		const ado = azureDevOpsAdapter({ call, available: () => true });
		expect(await ado.addComment(project, "42", "Linked <b>")).toBe("50");
		expect(call).toHaveBeenCalledWith(project, "add_comment", { work_item_id: 42, text: "Linked <b>" });
	});

	it("is refused when Azure DevOps gives back no id", async () => {
		for (const answer of [{}, { id: "" }, { id: 50 }, { id: "5a" }, null]) {
			const ado = azureDevOpsAdapter({ call: vi.fn().mockResolvedValue(answer), available: () => true });
			await expect(ado.addComment(project, "42", "x")).rejects.toBeInstanceOf(TrackerLinkError);
		}
	});

	it("is removed by its id", async () => {
		const call = vi.fn().mockResolvedValue({ deleted: false });
		await azureDevOpsAdapter({ call, available: () => true }).deleteComment(project, "42", "50");
		expect(call).toHaveBeenCalledWith(project, "delete_comment", { work_item_id: 42, comment_id: "50" });
	});
});
