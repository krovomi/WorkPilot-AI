/**
 * @vitest-environment jsdom
 */
/** GitHub connection: a failure names its reason, and a late failure of an earlier check is dropped. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkGitHubConnection, useSyncStatusStore } from "../sync-status-store";

const check = vi.fn();

beforeEach(() => {
	check.mockReset();
	(window as unknown as { electronAPI: unknown }).electronAPI = { checkGitHubConnection: check };
	useSyncStatusStore.setState({ syncStatus: null, connectionError: null });
});

describe("checkGitHubConnection", () => {
	it("keeps the error of the bridge, and none when what it threw says nothing", async () => {
		check.mockRejectedValueOnce(new Error("socket closed"));
		expect(await checkGitHubConnection("p1")).toBeNull();
		expect(useSyncStatusStore.getState().connectionError).toBe("socket closed");
		check.mockRejectedValueOnce("gone");
		await checkGitHubConnection("p1");
		expect(useSyncStatusStore.getState().connectionError).toBeNull();
	});

	it("drops an earlier check that fails after a newer one answered", async () => {
		let fail: (error: unknown) => void = () => undefined;
		check.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
		check.mockResolvedValueOnce({ success: true, data: { connected: true, repoFullName: "acme/site" } });
		const first = checkGitHubConnection("p2");
		await checkGitHubConnection("p2");
		fail(new Error("timeout"));
		expect(await first).toBeNull();
		expect(useSyncStatusStore.getState().connectionError).toBeNull();
		expect(useSyncStatusStore.getState().syncStatus).toMatchObject({ repoFullName: "acme/site" });
	});
});
