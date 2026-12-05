/**
 * The bridge forwards each tracker link call on its own channel, as data.
 */
import { describe, expect, it, vi } from "vitest";

const invokeIpc = vi.fn(async () => ({ success: true }));
vi.mock("../ipc-utils", () => ({ invokeIpc: (...args: unknown[]) => invokeIpc(...(args as [])) }));

import { IPC_CHANNELS } from "../../../../shared/constants";
import { createTrackerLinksAPI } from "../tracker-links-api";

describe("createTrackerLinksAPI", () => {
	it("invokes the tracker link channels with the project, the task, the tracker and the key", async () => {
		const api = createTrackerLinksAPI();
		await api.getAvailableTrackers("p1");
		expect(invokeIpc).toHaveBeenCalledWith(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, "p1");
		await api.lookupTrackerTicket("p1", "jira", "WP-1");
		expect(invokeIpc).toHaveBeenCalledWith(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, "p1", "jira", "WP-1");
		await api.linkTrackerTicket("p1", "t1", "github", "4", { comment: true });
		expect(invokeIpc).toHaveBeenCalledWith(IPC_CHANNELS.TRACKER_LINKS_LINK, "p1", "t1", "github", "4", {
			comment: true,
		});
		await api.unlinkTrackerTicket("p1", "t1", "github");
		expect(invokeIpc).toHaveBeenCalledWith(IPC_CHANNELS.TRACKER_LINKS_UNLINK, "p1", "t1", "github");
	});
});
