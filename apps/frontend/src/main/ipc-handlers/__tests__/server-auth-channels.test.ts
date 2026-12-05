/**
 * Server sign-in channels: each one hands its arguments to the server
 * connection module that checks them; signing in, accepting an invite,
 * changing mode, signing out and restoring the session tell the main window
 * the new state; signing out first leaves every live view of the server.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => {
	const fn = (name: string) => vi.fn(async (...args: unknown[]) => ({ [name]: args }));
	return {
		handlers: new Map<string, Handler>(),
		order: [] as string[],
		state: { mode: "server", isAuthenticated: true },
		conn: {
			acceptInvite: fn("acceptInvite"),
			createInvite: fn("createInvite"),
			getServerAuthConfig: fn("getServerAuthConfig"),
			listInvites: fn("listInvites"),
			loginLocal: fn("loginLocal"),
			logout: fn("logout"),
			lookupInvite: fn("lookupInvite"),
			restoreSession: fn("restoreSession"),
			revokeInvite: fn("revokeInvite"),
			setMode: vi.fn(),
		},
		tokens: {
			createAccessToken: fn("createAccessToken"),
			listAccessTokens: fn("listAccessTokens"),
			revokeAccessToken: fn("revokeAccessToken"),
		},
		secrets: {
			deleteServerSecret: fn("deleteServerSecret"),
			listServerSecrets: fn("listServerSecrets"),
			setServerSecret: fn("setServerSecret"),
		},
		needsYou: {
			deleteServerNeedsYouChannel: fn("deleteServerNeedsYouChannel"),
			getServerNeedsYou: fn("getServerNeedsYou"),
			saveServerNeedsYouChannel: fn("saveServerNeedsYouChannel"),
			saveServerNeedsYouPreferences: fn("saveServerNeedsYouPreferences"),
			testServerNeedsYouChannel: fn("testServerNeedsYouChannel"),
		},
		reset: {
			confirmPasswordReset: fn("confirmPasswordReset"),
			issuePasswordReset: fn("issuePasswordReset"),
			lookupPasswordReset: fn("lookupPasswordReset"),
			requestPasswordReset: fn("requestPasswordReset"),
		},
		pullServerInterface: fn("pullServerInterface"),
		getServerSession: fn("getServerSession"),
	};
});
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../server-connection", () => ({ ...h.conn, getAuthState: () => h.state }));
vi.mock("../../server-access-tokens", () => h.tokens);
vi.mock("../../server-user-secrets", () => h.secrets);
vi.mock("../../server-needs-you", () => h.needsYou);
vi.mock("../../server-password-reset", () => h.reset);
vi.mock("../../server-menu-layout", () => ({ pullServerInterface: h.pullServerInterface }));
vi.mock("../../server-session-info", () => ({ getServerSession: h.getServerSession }));
vi.mock("../../server-board-live", () => ({ unwatchAllServerBoards: () => h.order.push("boards") }));
vi.mock("../../server-team-room", () => ({ leaveAllTeamRooms: () => h.order.push("rooms") }));
vi.mock("../../server-card-logs", () => ({ unwatchAllServerCardLogs: () => h.order.push("logs") }));
vi.mock("../../server-live-views", () => ({ unwatchAllServerViews: () => h.order.push("views") }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerServerAuthHandlers } from "../server-auth-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const url = "https://wp.example";
let win: ReturnType<typeof fakeWindow> | null;
const changed = () => win?.sent.filter(([channel]) => channel === C.SERVER_AUTH_STATE_CHANGED).length;

beforeEach(() => {
	h.handlers.clear();
	h.order.length = 0;
	h.conn.setMode.mockReset();
	h.conn.setMode.mockReturnValue(true);
	h.conn.logout.mockImplementation(async () => {
		h.order.push("logout");
		return {};
	});
	win = fakeWindow();
	registerServerAuthHandlers(() => win as never);
});

describe("server sign-in channels", () => {
	it("hand each request to the module that checks it", async () => {
		const forwarded: [string, unknown[], Record<string, unknown>, string][] = [
			[C.SERVER_AUTH_GET_CONFIG, [url], h.conn, "getServerAuthConfig"],
			[C.SERVER_AUTH_LOOKUP_INVITE, [url, "tok"], h.conn, "lookupInvite"],
			[C.SERVER_AUTH_REQUEST_PASSWORD_RESET, [url, "a@b.example"], h.reset, "requestPasswordReset"],
			[C.SERVER_AUTH_LOOKUP_PASSWORD_RESET, [url, "link"], h.reset, "lookupPasswordReset"],
			[C.SERVER_AUTH_CONFIRM_PASSWORD_RESET, [url, "link", "pw"], h.reset, "confirmPasswordReset"],
			[C.SERVER_AUTH_ISSUE_PASSWORD_RESET, ["u1"], h.reset, "issuePasswordReset"],
			[C.SERVER_AUTH_CREATE_INVITE, [{ email: "a@b.example", role: "member" }], h.conn, "createInvite"],
			[C.SERVER_AUTH_LIST_INVITES, [], h.conn, "listInvites"],
			[C.SERVER_AUTH_REVOKE_INVITE, ["inv-1"], h.conn, "revokeInvite"],
			[C.SERVER_AUTH_LIST_ACCESS_TOKENS, [], h.tokens, "listAccessTokens"],
			[C.SERVER_AUTH_CREATE_ACCESS_TOKEN, ["ci", "read", 30], h.tokens, "createAccessToken"],
			[C.SERVER_AUTH_REVOKE_ACCESS_TOKEN, ["t1"], h.tokens, "revokeAccessToken"],
			[C.SERVER_AUTH_LIST_SECRETS, [], h.secrets, "listServerSecrets"],
			[C.SERVER_AUTH_SET_SECRET, ["github", "value"], h.secrets, "setServerSecret"],
			[C.SERVER_AUTH_DELETE_SECRET, ["github"], h.secrets, "deleteServerSecret"],
			[C.SERVER_AUTH_PULL_UI_PREFERENCES, [], h, "pullServerInterface"],
			[C.SERVER_AUTH_GET_SESSION, [], h, "getServerSession"],
			[C.SERVER_NEEDS_YOU_GET, [], h.needsYou, "getServerNeedsYou"],
			[C.SERVER_NEEDS_YOU_SAVE_CHANNEL, ["slack", { on: true }], h.needsYou, "saveServerNeedsYouChannel"],
			[C.SERVER_NEEDS_YOU_DELETE_CHANNEL, ["slack"], h.needsYou, "deleteServerNeedsYouChannel"],
			[C.SERVER_NEEDS_YOU_TEST_CHANNEL, ["slack"], h.needsYou, "testServerNeedsYouChannel"],
			[C.SERVER_NEEDS_YOU_SAVE_PREFERENCES, [{ quiet: true }], h.needsYou, "saveServerNeedsYouPreferences"],
		];
		for (const [channel, args, module, name] of forwarded) {
			await expect(call(channel, ...args)).resolves.toEqual({ [name]: args });
			expect(module[name]).toHaveBeenCalledWith(...args);
		}
		expect(call(C.SERVER_AUTH_GET_STATE)).toBe(h.state);
		expect(changed()).toBe(0);
	});

	it("switch mode, sign in and accept an invite on the server named, then tell the window", async () => {
		expect(call(C.SERVER_AUTH_SET_MODE, "local")).toBe(h.state);
		await expect(call(C.SERVER_AUTH_LOGIN_LOCAL, url, "a@b.example", "pw")).resolves.toEqual({
			loginLocal: ["a@b.example", "pw"],
		});
		await expect(call(C.SERVER_AUTH_ACCEPT_INVITE, url, "tok", "Ana", "pw")).resolves.toEqual({
			acceptInvite: ["tok", "Ana", "pw"],
		});
		expect(h.conn.setMode.mock.calls).toEqual([
			["local", undefined],
			["server", url],
			["server", url],
		]);
		expect(win?.sent).toEqual(Array(3).fill([C.SERVER_AUTH_STATE_CHANGED, h.state]));
	});

	it("neither signs in nor accepts an invite on a server address it refuses", async () => {
		h.conn.setMode.mockReturnValue(false);
		const refused = { ok: false, error: "Invalid server URL" };
		await expect(call(C.SERVER_AUTH_LOGIN_LOCAL, "file:///etc", "a@b.example", "pw")).resolves.toEqual(refused);
		await expect(call(C.SERVER_AUTH_ACCEPT_INVITE, "file:///etc", "tok", "Ana", "pw")).resolves.toEqual(refused);
		expect(h.conn.loginLocal).not.toHaveBeenCalled();
		expect(h.conn.acceptInvite).not.toHaveBeenCalled();
		expect(changed()).toBe(0);
	});

	it("sign out after leaving every live view, and restore a session, telling the window each time", async () => {
		await expect(call(C.SERVER_AUTH_LOGOUT)).resolves.toBe(h.state);
		expect(h.order).toEqual(["boards", "rooms", "views", "logs", "logout"]);
		await expect(call(C.SERVER_AUTH_RESTORE)).resolves.toBe(h.state);
		expect(h.conn.restoreSession).toHaveBeenCalled();
		expect(changed()).toBe(2);
		win = null;
		await expect(call(C.SERVER_AUTH_RESTORE)).resolves.toBe(h.state);
	});
});
