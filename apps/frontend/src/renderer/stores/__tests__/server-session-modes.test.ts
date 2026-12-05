/**
 * Server session: the persisted session is read once per window, a switch to
 * local mode closes the connection gate, and a sign-out opens it again; the
 * permissions of the session that ended are dropped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const permissions = vi.hoisted(() => ({ load: vi.fn(), reset: vi.fn() }));
vi.mock("../permissions-store", () => ({ usePermissionsStore: { getState: () => permissions } }));
vi.mock("../project-store", () => ({ refreshProjects: vi.fn() }));

import { useServerSessionStore } from "../server-session-store";

const LOCAL = { mode: "local" as const, serverUrl: null, user: null, isAuthenticated: false, configured: true };
let serverAuth: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useServerSessionStore.getState();

beforeEach(() => {
	serverAuth = {
		restore: vi.fn().mockResolvedValue(LOCAL),
		onStateChanged: vi.fn(),
		setMode: vi.fn().mockResolvedValue(LOCAL),
		logout: vi.fn().mockResolvedValue({ ...LOCAL, mode: "server", serverUrl: "https://wp.example.com" }),
	};
	vi.stubGlobal("window", { electronAPI: { serverAuth } });
	useServerSessionStore.setState({ initialized: false, isLoginScreenOpen: false, sessionResolved: false });
	permissions.reset.mockClear();
});

afterEach(() => vi.unstubAllGlobals());

describe("server session", () => {
	it("reads the persisted session once per window", async () => {
		await store().initialize();
		await store().initialize();
		expect(serverAuth.restore).toHaveBeenCalledTimes(1);
		expect(store()).toMatchObject({ mode: "local", isLoginScreenOpen: false, sessionResolved: true });
	});

	it("closes the gate when the person goes local", async () => {
		store().openLoginScreen();
		await store().switchToLocalMode();
		expect(serverAuth.setMode).toHaveBeenCalledWith("local");
		expect(store()).toMatchObject({ mode: "local", isLoginScreenOpen: false });
		expect(permissions.reset).toHaveBeenCalled();
	});

	it("opens the gate again after a sign-out", async () => {
		await store().logout();
		expect(store()).toMatchObject({ mode: "server", isAuthenticated: false, isLoginScreenOpen: true });
		expect(permissions.reset).toHaveBeenCalled();
	});
});
