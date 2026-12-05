/**
 * Server-mode connection manager (multi-user deployments).
 *
 * Holds the connection state for "server mode": which remote WorkPilot
 * server we talk to, the current user, and the JWT pair. The access token
 * lives only in main-process memory; the refresh token is persisted with
 * Electron safeStorage (OS-level encryption) so a restart keeps the session.
 *
 * In "local mode" (default) this module is dormant and every consumer
 * falls back to the historical localhost behavior.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { app, safeStorage } from "electron";
import { asyncEncryptionUsable } from "./secret-storage";
import { serverUrlFrom } from "./server-url";

export type ConnectionMode = "local" | "server";

export interface ServerUser {
	id: string;
	email: string;
	display_name: string;
	avatar_url?: string | null;
	role: string;
}

export interface ServerAuthState {
	mode: ConnectionMode;
	serverUrl: string | null;
	user: ServerUser | null;
	isAuthenticated: boolean;
	// True once the user has made an explicit connection choice (signed in to
	// a server, or picked local mode). Drives the first-launch login gate.
	configured: boolean;
}

interface TokenResponse {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	user: ServerUser;
}

interface PersistedState {
	mode: ConnectionMode;
	serverUrl: string | null;
	encryptedRefreshToken: string | null; // base64 of safeStorage buffer
}

let mode: ConnectionMode = "local";
let serverUrl: string | null = null;
let accessToken: string | null = null;
let refreshToken: string | null = null;
let currentUser: ServerUser | null = null;
// The organization every authed request acts in, sent as X-WorkPilot-Org.
let activeOrgId: string | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
// Whether a connection choice has ever been persisted (first-launch gate).
let configured = false;
// Shared in-flight restore so a concurrent main+renderer restore does not
// refresh twice (refresh rotates the token — a double call would fail).
let restoreInFlight: Promise<boolean> | null = null;

function stateFilePath(): string {
	return path.join(app.getPath("userData"), "server-connection.json");
}

// Writes are chained so an older state never lands after a newer one.
let persistChain: Promise<void> = Promise.resolve();

/** Never waits on a keyring that did not answer at startup (secret-storage.ts). */
function encryptionAvailable(): Promise<boolean> {
	return asyncEncryptionUsable();
}

async function writeState(state: {
	mode: ConnectionMode;
	serverUrl: string | null;
	refreshToken: string | null;
}): Promise<void> {
	let encryptedRefreshToken: string | null = null;
	if (state.refreshToken && (await encryptionAvailable())) {
		encryptedRefreshToken = (
			await safeStorage.encryptStringAsync(state.refreshToken)
		).toString("base64");
	}
	const persisted: PersistedState = {
		mode: state.mode,
		serverUrl: state.serverUrl,
		encryptedRefreshToken,
	};
	await fs.promises.writeFile(
		stateFilePath(),
		JSON.stringify(persisted),
		"utf-8",
	);
}

function persist(): void {
	configured = true;
	const snapshot = { mode, serverUrl, refreshToken };
	persistChain = persistChain
		.then(() => writeState(snapshot))
		.catch((err) => {
			console.error("[server-connection] Failed to persist state:", err);
		});
}

/** Resolves once every state change so far is on disk. */
export function flushPersistedState(): Promise<void> {
	return persistChain;
}

export async function loadPersistedState(): Promise<void> {
	try {
		if (!fs.existsSync(stateFilePath())) return;
		const raw = JSON.parse(
			await fs.promises.readFile(stateFilePath(), "utf-8"),
		) as PersistedState;
		// A persisted file means the user has already made a connection choice.
		configured = true;
		mode = raw.mode === "server" ? "server" : "local";
		serverUrl = raw.serverUrl || null;
		if (raw.encryptedRefreshToken && (await encryptionAvailable())) {
			refreshToken = (
				await safeStorage.decryptStringAsync(
					Buffer.from(raw.encryptedRefreshToken, "base64"),
				)
			).result;
		}
	} catch (err) {
		console.error("[server-connection] Failed to load persisted state:", err);
	}
}

export function isServerMode(): boolean {
	return mode === "server" && !!serverUrl;
}

export function getServerUrl(): string | null {
	return serverUrl;
}

export function getAccessToken(): string | null {
	return accessToken;
}

export function getAuthState(): ServerAuthState {
	return {
		mode,
		serverUrl,
		user: currentUser,
		isAuthenticated: !!accessToken,
		configured,
	};
}

/**
 * Switches between the local backend and a server. A session belongs to the
 * server that opened it: leaving that server, for local mode or another URL,
 * ends it. Returns false, changing nothing, for an unknown mode or a server URL
 * that is not http(s).
 */
export function setMode(newMode: unknown, url?: unknown): boolean {
	if (newMode !== "local" && newMode !== "server") return false;
	let nextUrl = serverUrl;
	if (newMode === "server" && url !== undefined && url !== "") {
		nextUrl = serverUrlFrom(url);
		if (!nextUrl) return false;
	}
	if (newMode === "local" || nextUrl !== serverUrl) clearSession();
	mode = newMode;
	serverUrl = nextUrl;
	persist();
	return true;
}

const signInListeners = new Set<() => void>();

/**
 * Called each time a session starts: a sign-in, or the session restored at
 * launch (not a token refresh). Returns the unsubscribe.
 */
export function onServerSignedIn(listener: () => void): () => void {
	signInListeners.add(listener);
	return () => signInListeners.delete(listener);
}

function applyTokens(tokens: TokenResponse): void {
	const startsSession = !accessToken;
	accessToken = tokens.access_token;
	refreshToken = tokens.refresh_token;
	currentUser = tokens.user;
	persist();
	scheduleRefresh(tokens.expires_in);
	if (!startsSession) return;
	for (const listener of signInListeners) {
		try {
			listener();
		} catch (err) {
			console.warn("[server-connection] A sign-in listener failed:", err);
		}
	}
}

function scheduleRefresh(expiresInSeconds: number): void {
	if (refreshTimer) clearTimeout(refreshTimer);
	// Refresh 60s before expiry (minimum 30s from now).
	const delayMs = Math.max((expiresInSeconds - 60) * 1000, 30_000);
	refreshTimer = setTimeout(() => {
		refreshSession().catch((err) =>
			console.error("[server-connection] Scheduled refresh failed:", err),
		);
	}, delayMs);
	refreshTimer.unref?.();
}

function clearSession(): void {
	accessToken = null;
	refreshToken = null;
	currentUser = null;
	// Signing out must not leave the next session pointed at the previous
	// user's tenant.
	activeOrgId = null;
	if (refreshTimer) {
		clearTimeout(refreshTimer);
		refreshTimer = null;
	}
}

async function serverFetch<T>(
	pathName: string,
	body: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
	if (!serverUrl) return { ok: false, error: "No server URL configured" };
	try {
		const res = await fetch(`${serverUrl}${pathName}`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		});
		const text = await res.text();
		if (!res.ok) {
			try {
				const parsed = JSON.parse(text) as { detail?: string };
				return { ok: false, error: parsed.detail || `HTTP ${res.status}` };
			} catch {
				return { ok: false, error: text || `HTTP ${res.status}` };
			}
		}
		return { ok: true, data: JSON.parse(text) as T };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export async function getServerAuthConfig(
	url: string,
): Promise<
	| {
			ok: true;
			data: {
				local_enabled: boolean;
				entra_enabled: boolean;
				entra_tenant_id: string | null;
				entra_client_id: string | null;
				/** Any OpenID Connect provider; read with `providerFromConfig`. */
				sso_enabled?: boolean;
				sso_name?: string;
				[key: string]: unknown;
			};
		  }
	| { ok: false; error: string }
> {
	try {
		const res = await fetch(`${url.replace(/\/+$/, "")}/auth/config`);
		if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
		return { ok: true, data: await res.json() };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Authenticated request against the current server, attaching the access
 * token and the organization it acts in. An expired access token is refreshed
 * once, shared with any concurrent caller, and the request sent again. With
 * `as: "text"` the answer comes back as text (a CSV or a file to save).
 */
export async function authedFetch<T>(
	pathName: string,
	method: string,
	body?: unknown,
	as: "json" | "text" = "json",
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
	if (!serverUrl) return { ok: false, error: "No server URL configured" };
	if (!accessToken) return { ok: false, error: "Not authenticated" };
	try {
		const send = () => {
			const headers: Record<string, string> = {
				"Content-Type": "application/json",
				Authorization: `Bearer ${accessToken}`,
			};
			// Which tenant this request acts in. The server verifies membership
			// against the database every time, so this only *selects* among the
			// organizations the caller already belongs to; it never grants access.
			if (activeOrgId) headers["X-WorkPilot-Org"] = activeOrgId;
			return fetch(`${serverUrl}${pathName}`, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		};
		let res = await send();
		if (res.status === 401 && (await refreshShared())) res = await send();
		const text = await res.text();
		if (!res.ok) {
			try {
				const parsed = JSON.parse(text) as { detail?: string };
				return { ok: false, error: parsed.detail || `HTTP ${res.status}` };
			} catch {
				return { ok: false, error: text || `HTTP ${res.status}` };
			}
		}
		if (as === "text") return { ok: true, data: text as T };
		return { ok: true, data: (text ? JSON.parse(text) : null) as T };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

export interface InviteLookup {
	email: string;
	role: string;
}

export interface InvitationPublic {
	id: string;
	email: string;
	role: string;
	project_id?: string | null;
	project_role?: string | null;
	expires_at: string;
	created_at: string;
}

export interface CreateInvitationResult extends InvitationPublic {
	invite_link: string;
	email_sent: boolean;
}

/**
 * Public invite lookup (no auth, no global state mutation): used by the
 * accept-invitation screen to prefill the bound email. POST (not GET) so the
 * token is never placed in a URL / proxy access log.
 */
export async function lookupInvite(
	url: string,
	token: string,
): Promise<{ ok: true; data: InviteLookup } | { ok: false; error: string }> {
	try {
		const res = await fetch(
			`${url.replace(/\/+$/, "")}/auth/invitations/lookup`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ token }),
			},
		);
		const text = await res.text();
		if (!res.ok) {
			try {
				const parsed = JSON.parse(text) as { detail?: string };
				return { ok: false, error: parsed.detail || `HTTP ${res.status}` };
			} catch {
				return { ok: false, error: `HTTP ${res.status}` };
			}
		}
		return { ok: true, data: JSON.parse(text) as InviteLookup };
	} catch (err) {
		return {
			ok: false,
			error: err instanceof Error ? err.message : String(err),
		};
	}
}

/**
 * Accept an invitation: creates the account server-side and auto-logs in.
 * The resulting token pair is stored in the main process (never the renderer).
 */
export async function acceptInvite(
	token: string,
	displayName: string,
	password: string,
): Promise<{ ok: true; user: ServerUser } | { ok: false; error: string }> {
	const result = await serverFetch<TokenResponse>("/auth/invitations/accept", {
		token,
		display_name: displayName,
		password,
	});
	if (!result.ok) return result;
	applyTokens(result.data);
	return { ok: true, user: result.data.user };
}

export async function createInvite(payload: {
	email: string;
	role?: string;
	org_role?: string | null;
	project_id?: string | null;
	project_role?: string | null;
}): Promise<
	{ ok: true; data: CreateInvitationResult } | { ok: false; error: string }
> {
	return authedFetch<CreateInvitationResult>(
		"/auth/invitations",
		"POST",
		payload,
	);
}

export async function listInvites(): Promise<
	{ ok: true; data: InvitationPublic[] } | { ok: false; error: string }
> {
	return authedFetch<InvitationPublic[]>("/auth/invitations", "GET");
}

export async function revokeInvite(
	invitationId: string,
): Promise<{ ok: true; data: { revoked: boolean } } | { ok: false; error: string }> {
	return authedFetch<{ revoked: boolean }>(
		`/auth/invitations/${encodeURIComponent(invitationId)}`,
		"DELETE",
	);
}

export async function loginLocal(
	email: string,
	password: string,
): Promise<{ ok: true; user: ServerUser } | { ok: false; error: string }> {
	const result = await serverFetch<TokenResponse>("/auth/login", {
		email,
		password,
	});
	if (!result.ok) return result;
	applyTokens(result.data);
	return { ok: true, user: result.data.user };
}

export async function loginWithEntraIdToken(
	idToken: string,
): Promise<{ ok: true; user: ServerUser } | { ok: false; error: string }> {
	const result = await serverFetch<TokenResponse>("/auth/oidc/exchange", {
		id_token: idToken,
	});
	if (!result.ok) return result;
	applyTokens(result.data);
	return { ok: true, user: result.data.user };
}

/** Hand the id_token of the server's OpenID Connect provider to the server. */
export async function loginWithSsoIdToken(
	idToken: string,
): Promise<{ ok: true; user: ServerUser } | { ok: false; error: string }> {
	const result = await serverFetch<TokenResponse>("/auth/sso/exchange", {
		id_token: idToken,
	});
	if (!result.ok) return result;
	applyTokens(result.data);
	return { ok: true, user: result.data.user };
}

export async function refreshSession(): Promise<boolean> {
	if (!refreshToken) return false;
	const result = await serverFetch<TokenResponse>("/auth/refresh", {
		refresh_token: refreshToken,
	});
	if (!result.ok) {
		console.warn("[server-connection] Refresh failed:", result.error);
		clearSession();
		persist();
		return false;
	}
	applyTokens(result.data);
	return true;
}

export async function logout(): Promise<void> {
	if (refreshToken && serverUrl) {
		await serverFetch("/auth/logout", { refresh_token: refreshToken }).catch(
			() => undefined,
		);
	}
	clearSession();
	persist();
}

/**
 * Try to restore a session at startup from the persisted refresh token.
 */
export async function restoreSession(): Promise<boolean> {
	if (accessToken) return true; // already restored this run
	if (!isServerMode() || !refreshToken) return false;
	return refreshShared();
}

/**
 * One refresh at a time: a concurrent main + renderer restore, or several
 * requests meeting an expired token together, must not rotate the refresh
 * token twice (the second call would fail and sign the user out).
 */
function refreshShared(): Promise<boolean> {
	if (restoreInFlight) return restoreInFlight;
	restoreInFlight = refreshSession().finally(() => {
		restoreInFlight = null;
	});
	return restoreInFlight;
}

// ---------------------------------------------------------------------------
// Administration (multi-tenant console)
// ---------------------------------------------------------------------------
//
// Thin wrappers over the /admin API. They exist in the main process because
// that is where the access token lives — it is never handed to the renderer.
// Nothing here is a permission check: the server decides, and these calls
// simply surface its answer.

export interface PermissionDescriptor {
	key: string;
	domain: string;
	action: string;
	labelKey: string;
	descriptionKey: string;
	privileged: boolean;
}

export interface OrganizationSummary {
	id: string;
	name: string;
	slug: string;
	is_active: boolean;
	created_at: string;
	my_role?: string | null;
}

export interface MyPermissions {
	user_id: string;
	platform_role: string;
	is_platform_admin: boolean;
	org_id: string | null;
	org_role: string | null;
	permissions: string[];
	organizations: OrganizationSummary[];
}

export interface RoleSummary {
	id: string;
	org_id: string | null;
	slug: string;
	name: string;
	description: string;
	is_system: boolean;
	scope: string;
	permissions: string[];
}

export interface OrgMemberSummary {
	user_id: string;
	email: string;
	display_name: string;
	avatar_url?: string | null;
	role_id: string;
	role_slug: string;
	role_name: string;
	is_active: boolean;
	created_at: string;
}

export interface QuotaSummary {
	org_id: string;
	max_users: number | null;
	max_projects: number | null;
	max_concurrent_runs: number | null;
	monthly_token_budget: number | null;
	enforce_hard_stop: boolean;
	used_users: number;
	used_projects: number;
	used_concurrent_runs: number;
	/** Every token the organization's runs and jobs used this month. */
	used_tokens_this_month?: number;
}

export interface AuditEntry {
	id: string;
	user_id: string | null;
	user_email?: string | null;
	org_id: string | null;
	project_id: string | null;
	action: string;
	payload: Record<string, unknown> | null;
	ip: string | null;
	created_at: string;
	/** The sign-in the action was made under, and how the person signed in. */
	login_id?: string | null;
	login_method?: string | null;
}

export interface SessionSummary {
	id: string;
	user_id: string;
	user_email?: string | null;
	user_agent: string | null;
	ip: string | null;
	created_at: string;
	expires_at: string;
}

export interface AdminOverview {
	org_id: string;
	org_name: string;
	users_total: number;
	users_active: number;
	projects_total: number;
	specs_total: number;
	runs_active: number;
	runs_queued: number;
	runs_24h: number;
	runs_failed_24h: number;
	run_success_rate_7d: number;
	quota: QuotaSummary;
	runs_by_day: Array<{ date: string; count: number }>;
	runs_by_status: Record<string, number>;
	top_users: Array<{ user_id: string; display_name: string; runs: number }>;
	recent_failures: Array<{
		run_id: string;
		phase: string;
		error: string;
		finished_at: string;
	}>;
}

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export function getActiveOrgId(): string | null {
	return activeOrgId;
}

/**
 * Choose which organization subsequent requests act in.
 *
 * Local only: it sets a header the server still validates. Selecting an
 * organization the user does not belong to simply has no effect — the server
 * falls back to one they do.
 */
export function setActiveOrg(orgId: string | null): void {
	activeOrgId = orgId;
}

export async function fetchMyPermissions(): Promise<Result<MyPermissions>> {
	const result = await authedFetch<MyPermissions>("/auth/me/permissions", "GET");
	if (result.ok && !activeOrgId && result.data.org_id) {
		// Adopt whichever organization the server resolved, so the header and
		// the server agree from the second request onward.
		activeOrgId = result.data.org_id;
	}
	return result;
}

export async function switchOrg(orgId: string): Promise<Result<true>> {
	const result = await authedFetch<{
		access_token: string;
		refresh_token: string;
		expires_in: number;
		user: ServerUser;
	}>("/auth/switch-org", "POST", { org_id: orgId });
	if (!result.ok) return result;
	// The new pair is bound to the chosen organization; adopting it keeps the
	// token and the header in step.
	accessToken = result.data.access_token;
	refreshToken = result.data.refresh_token;
	currentUser = result.data.user;
	activeOrgId = orgId;
	persist();
	return { ok: true, data: true };
}

/** A server id (UUID-shaped): also safe to put in a URL path. */
const SERVER_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** A role slug as the server defines it (`schemas.py`). */
const ROLE_SLUG = /^[a-z0-9][a-z0-9-]{1,59}$/;

/**
 * An admin request about one record: refused before any request when the id
 * the renderer sent is not a server id.
 */
function adminRecord<T>(
	id: unknown,
	path: (id: string) => string,
	method: string,
	body?: unknown,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
	if (typeof id !== "string" || !SERVER_ID.test(id)) {
		return Promise.resolve({ ok: false, error: "Invalid id" });
	}
	return authedFetch<T>(path(encodeURIComponent(id)), method, body);
}

export const adminApi = {
	permissions: () => authedFetch<PermissionDescriptor[]>("/admin/permissions", "GET"),
	listRoles: () => authedFetch<RoleSummary[]>("/admin/roles", "GET"),
	createRole: (body: {
		slug: string;
		name: string;
		description?: string;
		scope?: string;
		permissions: string[];
	}) => authedFetch<RoleSummary>("/admin/roles", "POST", body),
	updateRole: (
		roleId: string,
		body: { name?: string; description?: string; permissions?: string[] },
	) => adminRecord<RoleSummary>(roleId, (id) => `/admin/roles/${id}`, "PATCH", body),
	deleteRole: (roleId: string) =>
		adminRecord<{ deleted: boolean }>(roleId, (id) => `/admin/roles/${id}`, "DELETE"),

	listMembers: () => authedFetch<OrgMemberSummary[]>("/admin/members", "GET"),
	addMember: (
		body: { user_id: string; role_slug: string } | { email: string; role_slug: string },
	) => authedFetch<OrgMemberSummary>("/admin/members", "POST", body),
	updateMemberRole: (userId: string, roleSlug: string) =>
		typeof roleSlug === "string" && ROLE_SLUG.test(roleSlug)
			? adminRecord<OrgMemberSummary>(userId, (id) => `/admin/members/${id}`, "PATCH", {
					role_slug: roleSlug,
				})
			: Promise.resolve({ ok: false as const, error: "Invalid role" }),
	removeMember: (userId: string) =>
		adminRecord<{ removed: boolean }>(userId, (id) => `/admin/members/${id}`, "DELETE"),

	listOrgs: () => authedFetch<OrganizationSummary[]>("/admin/orgs", "GET"),
	createOrg: (body: { name: string; slug: string }) =>
		authedFetch<OrganizationSummary>("/admin/orgs", "POST", body),
	updateOrg: (
		orgId: string,
		body: { name?: string; is_active?: boolean; disabled_permissions?: string[] },
	) => adminRecord<OrganizationSummary>(orgId, (id) => `/admin/orgs/${id}`, "PATCH", body),
	deleteOrg: (orgId: string) =>
		adminRecord<{ deleted: boolean }>(orgId, (id) => `/admin/orgs/${id}`, "DELETE"),

	listUsers: () => authedFetch<ServerUser[]>("/admin/users", "GET"),
	deactivateUser: (userId: string) =>
		adminRecord<ServerUser>(userId, (id) => `/admin/users/${id}/deactivate`, "POST"),
	activateUser: (userId: string) =>
		adminRecord<ServerUser>(userId, (id) => `/admin/users/${id}/activate`, "POST"),

	listSessions: () => authedFetch<SessionSummary[]>("/admin/sessions", "GET"),
	revokeSessions: (userId: string) =>
		adminRecord<{ revoked: number }>(userId, (id) => `/admin/sessions/${id}`, "DELETE"),

	getQuotas: () => authedFetch<QuotaSummary>("/admin/quotas", "GET"),
	setQuotas: (body: Partial<Omit<QuotaSummary, "org_id">>) =>
		authedFetch<QuotaSummary>("/admin/quotas", "PUT", body),

	listAudit: (params?: { action?: string; limit?: number; offset?: number }) => {
		const query = new URLSearchParams();
		if (params?.action) query.set("action", params.action);
		if (params?.limit) query.set("limit", String(params.limit));
		if (params?.offset) query.set("offset", String(params.offset));
		const suffix = query.toString() ? `?${query}` : "";
		return authedFetch<AuditEntry[]>(`/admin/audit${suffix}`, "GET");
	},

	overview: () => authedFetch<AdminOverview>("/admin/overview", "GET"),
};
