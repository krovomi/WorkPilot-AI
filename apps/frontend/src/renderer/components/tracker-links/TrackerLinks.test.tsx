/**
 * A card linked to a ticket, on screen: the badges on the card, the link
 * dialog (opened from the card's menu or the task's detail), and the
 * « Linked tickets » section that changes, unlinks or mentions the card on
 * its ticket.
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TrackerTicket } from "../../../shared/tracker-links";
import type { Task, TaskMetadata } from "../../../shared/types";
import i18n from "../../../shared/i18n";
import { toast } from "../../hooks/use-toast";
import { trackerLinkErrorText } from "../../lib/tracker-link-errors";
import { useProjectStore } from "../../stores/project-store";
import { useTaskStore } from "../../stores/task-store";
import { useTrackerLinkRequestStore } from "../../stores/tracker-link-request-store";
import { BoardDialogs } from "../kanban/BoardDialogs";
import { TrackerBadges } from "./TrackerBadges";
import { TrackerLinkDialog } from "./TrackerLinkDialog";
import { TrackerLinksSection } from "./TrackerLinksSection";

vi.mock("../../hooks/use-toast", () => ({ toast: vi.fn() }));

const t = i18n.t.bind(i18n) as unknown as TFunction;

const card = (id: string, metadata: TaskMetadata = {}) =>
	({
		id,
		specId: `00${id}-card`,
		title: `Card ${id}`,
		projectId: "p1",
		status: "backlog",
		metadata,
		updatedAt: new Date(0),
	}) as unknown as Task;

const ticket = (key: string, extra: Partial<TrackerTicket> = {}): TrackerTicket => ({
	tracker: "jira",
	key,
	url: `https://acme.atlassian.net/browse/${key}`,
	title: `Issue ${key}`,
	state: "To Do",
	...extra,
});

const api = {
	getAvailableTrackers: vi.fn(),
	lookupTrackerTicket: vi.fn(),
	linkTrackerTicket: vi.fn(),
	unlinkTrackerTicket: vi.fn(),
	openExternal: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	vi.mocked(toast).mockClear();
	api.getAvailableTrackers.mockResolvedValue({ success: true, data: ["jira", "github"] });
	api.lookupTrackerTicket.mockImplementation(async (_p: string, tracker: string, key: string) =>
		key === "WP-404"
			? { success: false, error: "JIRA_ISSUE_NOT_FOUND" }
			: { success: true, data: ticket(key, { tracker: tracker as TrackerTicket["tracker"] }) },
	);
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop" }] } as never);
	useTaskStore.setState({ tasks: [card("a"), card("b", { jiraIdentifier: "WP-7" })] });
	useTrackerLinkRequestStore.getState().close();
});

async function openFromMenu(id = "a") {
	render(<BoardDialogs />);
	act(() => useTrackerLinkRequestStore.getState().request(id));
	return screen.findByRole("dialog");
}

describe("the badges on a card", () => {
	it("show each linked ticket and open it", async () => {
		const user = userEvent.setup();
		render(
			<TrackerBadges
				t={t}
				task={card("a", {
					jiraIdentifier: "WP-3",
					jiraUrl: "https://acme.atlassian.net/browse/WP-3",
					githubIssueNumber: 4,
				})}
			/>,
		);
		await user.click(screen.getByText("WP-3"));
		expect(api.openExternal).toHaveBeenCalledWith("https://acme.atlassian.net/browse/WP-3");
		await user.click(screen.getByText("#4"));
		expect(api.openExternal).toHaveBeenCalledTimes(1);
		expect(screen.getByTitle("Open in GitHub")).toBeInTheDocument();
	});

	it("are nothing on a card with no ticket", () => {
		const { container } = render(<TrackerBadges t={t} task={card("a")} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("the link dialog", () => {
	it("reads the ticket, shows it and the comment, then links the card", async () => {
		const user = userEvent.setup();
		api.linkTrackerTicket.mockResolvedValue({
			success: true,
			data: { metadata: { jiraIdentifier: "WP-12", trackerLinks: { jira: { comment: "9" } } } },
		});
		const dialog = await openFromMenu();
		const field = within(dialog).getByLabelText("Ticket key, number or address");
		expect(within(dialog).getByRole("button", { name: "Link" })).toBeDisabled();

		await user.type(field, "nope{Enter}");
		expect(within(dialog).getByText("This is not a Jira ticket key.")).toBeInTheDocument();
		expect(api.lookupTrackerTicket).not.toHaveBeenCalled();
		await user.clear(field);
		await user.type(field, "https://acme.atlassian.net/browse/wp-12{Enter}");

		expect(await within(dialog).findByText("Issue WP-12")).toBeInTheDocument();
		expect(within(dialog).getByText("WP-12 · To Do")).toBeInTheDocument();
		expect(within(dialog).getByText(/This ticket is linked to the WorkPilot task “Card a” \(00a-card\) in project Shop/)).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Link" }));

		expect(api.linkTrackerTicket).toHaveBeenCalledWith("p1", "a", "jira", "WP-12", { comment: true });
		expect(useTaskStore.getState().tasks[0].metadata?.jiraIdentifier).toBe("WP-12");
		expect(toast).toHaveBeenCalledWith({
			title: "Task linked to WP-12",
			description: "A comment on the ticket now names the task.",
		});
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(useTrackerLinkRequestStore.getState().taskId).toBeNull();
	});

	it("links without a comment when unticked, on the tracker picked, and says when the comment failed", async () => {
		const user = userEvent.setup();
		api.linkTrackerTicket.mockResolvedValue({
			success: true,
			data: { metadata: { githubIssueNumber: 4 }, commentError: "TRACKER_SAVE_FAILED" },
		});
		const dialog = await openFromMenu();
		await user.click(within(dialog).getByRole("button", { name: "GitHub" }));
		expect(within(dialog).getByText("For example 42 or #42, or the issue's address.")).toBeInTheDocument();
		await user.type(within(dialog).getByLabelText("Ticket key, number or address"), "#4");
		await user.click(within(dialog).getByRole("button", { name: "Check" }));
		await within(dialog).findByText("Issue 4");
		await user.click(within(dialog).getByRole("checkbox"));
		expect(within(dialog).queryByText("The comment:")).toBeNull();
		await user.click(within(dialog).getByRole("button", { name: "Link" }));
		expect(api.linkTrackerTicket).toHaveBeenCalledWith("p1", "a", "github", "4", { comment: false });
		expect(toast).toHaveBeenCalledWith({
			title: "Task linked to #4",
			description: "The task is linked, but the comment could not be written: The task could not be saved.",
			variant: "destructive",
		});
	});

	it("warns of a ticket another card has, and links again with Enter", async () => {
		const user = userEvent.setup();
		api.linkTrackerTicket.mockResolvedValue({ success: true, data: { metadata: { jiraIdentifier: "WP-7" } } });
		const dialog = await openFromMenu();
		const field = within(dialog).getByLabelText("Ticket key, number or address");
		await user.type(field, "WP-7{Enter}");
		expect(await within(dialog).findByText("This ticket is already linked to the task “Card b”.")).toBeInTheDocument();
		await user.type(field, "{Enter}");
		expect(api.linkTrackerTicket).toHaveBeenCalledTimes(1);
		expect(toast).toHaveBeenCalledWith({ title: "Task linked to WP-7", description: undefined });
	});

	it("says what the tracker answered, and what refused the link", async () => {
		const user = userEvent.setup();
		api.linkTrackerTicket.mockResolvedValue({ success: false, error: "TRACKER_TASK_NOT_FOUND" });
		const dialog = await openFromMenu();
		const field = within(dialog).getByLabelText("Ticket key, number or address");
		await user.type(field, "WP-404{Enter}");
		expect(await within(dialog).findByText(i18n.t("settings:jiraErrors.JIRA_ISSUE_NOT_FOUND"))).toBeInTheDocument();
		await user.type(field, "1");
		expect(within(dialog).queryByText(i18n.t("settings:jiraErrors.JIRA_ISSUE_NOT_FOUND"))).toBeNull();
		await user.type(field, "{Enter}");
		await within(dialog).findByText("Issue WP-4041");
		await user.click(within(dialog).getByRole("button", { name: "Link" }));
		expect(toast).toHaveBeenCalledWith({
			title: "The task could not be linked",
			description: "The task no longer exists.",
			variant: "destructive",
		});
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
		expect(useTrackerLinkRequestStore.getState().taskId).toBeNull();
	});

	it("changes the ticket of a tracker, and writes no second comment on the same one", async () => {
		const user = userEvent.setup();
		const task = card("a", { jiraIdentifier: "WP-7", trackerLinks: { jira: { comment: "3" } } });
		useTaskStore.setState({ tasks: [task] });
		api.linkTrackerTicket.mockResolvedValue({ success: true, data: { metadata: task.metadata } });
		render(<BoardDialogs />);
		act(() => useTrackerLinkRequestStore.getState().request("a", "jira"));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByText("Change the Jira ticket")).toBeInTheDocument();
		await user.type(within(dialog).getByLabelText("Ticket key, number or address"), "WP-7{Enter}");
		await within(dialog).findByText("Issue WP-7");
		expect(within(dialog).queryByRole("checkbox")).toBeNull();
		await user.click(within(dialog).getByRole("button", { name: "Link" }));
		expect(api.linkTrackerTicket).toHaveBeenCalledWith("p1", "a", "jira", "WP-7", { comment: false });
	});

	it("says when the project has no tracker, and starts on the only one it has", async () => {
		const user = userEvent.setup();
		useProjectStore.setState({ projects: [] } as never);
		api.getAvailableTrackers.mockResolvedValue({ success: false, error: "x" });
		let dialog = await openFromMenu();
		expect(await within(dialog).findByText(/No tracker is set up for this project/)).toBeInTheDocument();
		act(() => useTrackerLinkRequestStore.getState().close());

		api.getAvailableTrackers.mockResolvedValue({ success: true, data: ["gitlab"] });
		act(() => useTrackerLinkRequestStore.getState().request("a", "jira"));
		dialog = await screen.findByRole("dialog");
		expect(await within(dialog).findByText("For example 42 or #42, or the issue's address.")).toBeInTheDocument();
		expect(within(dialog).queryByRole("button", { name: "GitLab" })).toBeNull();
		api.lookupTrackerTicket.mockResolvedValue({ success: true, data: ticket("8", { tracker: "gitlab", state: undefined }) });
		await user.type(within(dialog).getByLabelText("Ticket key, number or address"), "8{Enter}");
		expect(await within(dialog).findByText("Issue 8")).toBeInTheDocument();
		expect(within(dialog).getByText("#8")).toBeInTheDocument();
		// No project name to give: the comment names none.
		expect(within(dialog).getByText(/in project \. To find it/)).toBeInTheDocument();
		await user.keyboard("{Escape}");
		await waitFor(() => expect(useTrackerLinkRequestStore.getState().taskId).toBeNull());
	});

	it("is closed for a card that is gone, and when not open", () => {
		const { container } = render(<BoardDialogs />);
		act(() => useTrackerLinkRequestStore.getState().request("zz"));
		expect(screen.queryByRole("dialog")).toBeNull();
		render(<TrackerLinkDialog task={card("a")} open={false} onOpenChange={vi.fn()} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("stays open while a link is under way", async () => {
		const user = userEvent.setup();
		let done: (value: unknown) => void = () => undefined;
		api.linkTrackerTicket.mockReturnValue(new Promise((resolve) => (done = resolve)));
		const dialog = await openFromMenu();
		await user.type(within(dialog).getByLabelText("Ticket key, number or address"), "WP-1{Enter}");
		await within(dialog).findByText("Issue WP-1");
		await user.click(within(dialog).getByRole("button", { name: "Link" }));
		expect(within(dialog).getByText("Linking…")).toBeInTheDocument();
		await user.keyboard("{Escape}");
		expect(screen.getByRole("dialog")).toBeInTheDocument();
		await act(async () => done({ success: true, data: { metadata: {} } }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("ignores the trackers answered after it closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.getAvailableTrackers.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const { unmount } = render(<TrackerLinkDialog task={card("a")} open onOpenChange={vi.fn()} />);
		unmount();
		await act(async () => answer({ success: true, data: ["jira"] }));
		expect(api.getAvailableTrackers).toHaveBeenCalledTimes(1);
	});
});

describe("the linked tickets section", () => {
	const linked = card("a", {
		jiraIdentifier: "WP-3",
		jiraUrl: "https://acme.atlassian.net/browse/WP-3",
		jiraState: "In Progress",
		githubIssueNumber: 4,
		trackerLinks: { jira: { title: "Checkout fails", comment: "9" } },
	});

	it("shows each ticket, whether its tracker names the task, and opens it", async () => {
		const user = userEvent.setup();
		render(<TrackerLinksSection task={linked} />);
		expect(screen.getByText("Checkout fails")).toBeInTheDocument();
		expect(screen.getByText("In Progress")).toBeInTheDocument();
		expect(screen.getByText("A comment in Jira names this task.")).toBeInTheDocument();
		expect(screen.getByText("Nothing in GitHub names this task yet.")).toBeInTheDocument();
		expect(screen.getByText("Imported")).toBeInTheDocument();
		await user.click(screen.getByTitle("Open WP-3 in Jira"));
		expect(api.openExternal).toHaveBeenCalledWith("https://acme.atlassian.net/browse/WP-3");
		expect(screen.getByText("#4")).toBeInTheDocument();
	});

	it("says when there is none, and shows no action when it cannot change the card", () => {
		render(<TrackerLinksSection task={card("a")} editable={false} />);
		expect(screen.getByText("No ticket is linked to this task.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Link a ticket" })).toBeNull();
	});

	it("opens the dialog to link one, on a tracker the card has none of, or to change one", async () => {
		const user = userEvent.setup();
		api.getAvailableTrackers.mockResolvedValue({ success: true, data: ["jira", "github", "gitlab"] });
		render(<TrackerLinksSection task={linked} />);
		await user.click(screen.getByRole("button", { name: "Link a ticket" }));
		expect(await screen.findByRole("button", { name: "GitLab", pressed: true })).toBeInTheDocument();
		expect(screen.getByText("Link the task to a ticket")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		await user.click(screen.getAllByRole("button", { name: "Change" })[0]);
		expect(await screen.findByText("Change the Jira ticket")).toBeInTheDocument();
	});

	it("unlinks a ticket once confirmed, the comment with it", async () => {
		const user = userEvent.setup();
		useTaskStore.setState({ tasks: [linked] });
		api.unlinkTrackerTicket.mockResolvedValue({ success: true, data: { metadata: { githubIssueNumber: 4 } } });
		render(<TrackerLinksSection task={linked} />);
		await user.click(screen.getAllByRole("button", { name: "Unlink" })[0]);
		const confirm = await screen.findByRole("alertdialog");
		expect(within(confirm).getByText(/the comment written on the ticket will be removed/)).toBeInTheDocument();
		await user.click(within(confirm).getByRole("button", { name: "Unlink" }));
		expect(api.unlinkTrackerTicket).toHaveBeenCalledWith("p1", "a", "jira");
		expect(useTaskStore.getState().tasks[0].metadata).toEqual({ githubIssueNumber: 4 });
		expect(toast).toHaveBeenCalledWith({ title: "Task unlinked from WP-3" });
	});

	it("says when the comment stayed, when the unlink failed, and lets one cancel", async () => {
		const user = userEvent.setup();
		api.unlinkTrackerTicket
			.mockResolvedValueOnce({ success: true, data: { metadata: {}, commentError: "Jira is down" } })
			.mockResolvedValueOnce({ success: false, error: "TRACKER_NOT_LINKED" });
		render(<TrackerLinksSection task={linked} />);
		await user.click(screen.getAllByRole("button", { name: "Unlink" })[1]);
		let confirm = await screen.findByRole("alertdialog");
		expect(within(confirm).getByText("The task will no longer be linked to the GitHub ticket.")).toBeInTheDocument();
		await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

		await user.click(screen.getAllByRole("button", { name: "Unlink" })[1]);
		confirm = await screen.findByRole("alertdialog");
		await user.click(within(confirm).getByRole("button", { name: "Unlink" }));
		expect(toast).toHaveBeenCalledWith({
			title: "Task unlinked from #4",
			description: "The task is unlinked, but the comment could not be removed from the ticket: Jira is down",
			variant: "destructive",
		});

		await user.click(screen.getAllByRole("button", { name: "Unlink" })[1]);
		confirm = await screen.findByRole("alertdialog");
		await user.click(within(confirm).getByRole("button", { name: "Unlink" }));
		expect(toast).toHaveBeenLastCalledWith({
			title: "The ticket could not be unlinked",
			description: "The task is not linked to a ticket of this tracker.",
			variant: "destructive",
		});
	});

	it("keeps the question open while the unlink is under way", async () => {
		const user = userEvent.setup();
		let done: (value: unknown) => void = () => undefined;
		api.unlinkTrackerTicket.mockReturnValue(new Promise((resolve) => (done = resolve)));
		render(<TrackerLinksSection task={linked} />);
		await user.click(screen.getAllByRole("button", { name: "Unlink" })[0]);
		const confirm = await screen.findByRole("alertdialog");
		await user.click(within(confirm).getByRole("button", { name: "Unlink" }));
		await user.keyboard("{Escape}");
		expect(screen.getByRole("alertdialog")).toBeInTheDocument();
		await act(async () => done({ success: true, data: { metadata: {} } }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	});

	it("mentions the task on a ticket that does not name it yet", async () => {
		const user = userEvent.setup();
		api.linkTrackerTicket
			.mockResolvedValueOnce({ success: true, data: { metadata: { githubIssueNumber: 4 } } })
			.mockResolvedValueOnce({ success: true, data: { metadata: {}, commentError: "nope" } })
			.mockResolvedValueOnce({ success: false, error: undefined });
		render(<TrackerLinksSection task={linked} />);
		const mention = screen.getByRole("button", { name: "Mention it in GitHub" });
		await user.click(mention);
		expect(api.linkTrackerTicket).toHaveBeenCalledWith("p1", "a", "github", "4", { comment: true });
		expect(toast).toHaveBeenLastCalledWith({ title: "A comment on the ticket now names the task." });
		await user.click(screen.getByRole("button", { name: "Mention it in GitHub" }));
		expect(toast).toHaveBeenLastCalledWith({
			title: "Task linked to #4",
			description: "The task is linked, but the comment could not be written: nope",
			variant: "destructive",
		});
		await user.click(screen.getByRole("button", { name: "Mention it in GitHub" }));
		expect(toast).toHaveBeenLastCalledWith({
			title: "The task could not be linked",
			description: "The task could not be linked",
			variant: "destructive",
		});
	});
});

describe("a link failure in words", () => {
	it("is the link's code, Jira's code, or the tracker's own words", () => {
		expect(trackerLinkErrorText("TRACKER_INVALID_KEY", t)).toBe("This ticket key is not valid.");
		expect(trackerLinkErrorText("JIRA_AUTH_FAILED", t)).toBe(i18n.t("settings:jiraErrors.JIRA_AUTH_FAILED"));
		expect(trackerLinkErrorText("Rate limited", t)).toBe("Rate limited");
		expect(trackerLinkErrorText(undefined, t)).toBe("The task could not be linked");
	});
});
