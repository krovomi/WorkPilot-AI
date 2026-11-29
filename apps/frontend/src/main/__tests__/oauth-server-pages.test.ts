/**
 * The OAuth callback server answers this machine only, and the pages it
 * renders show what a request sent as text.
 */

import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../copilot-oauth", () => ({
	handleCopilotOAuthCallback: vi.fn(async () => ({
		success: true,
		username: "<i>dev</i>",
		profileName: "<b>work</b>",
	})),
}));

import { OAUTH_SERVER_HOST, OAuthServer } from "../oauth-server";

let server: OAuthServer | null = null;

async function startServer(): Promise<string> {
	server = new OAuthServer(0);
	await server.start();
	const address = (
		server as unknown as { server: { address(): AddressInfo } }
	).server.address();
	expect(address.address).toBe(OAUTH_SERVER_HOST);
	return `http://${OAUTH_SERVER_HOST}:${address.port}`;
}

describe("OAuth callback server", () => {
	afterEach(async () => {
		await server?.stop();
		server = null;
	});

	it("listens on the loopback address", async () => {
		await startServer();
	});

	it("shows the error a request sent as text", async () => {
		const base = await startServer();
		const res = await fetch(
			`${base}/oauth/callback?error=${encodeURIComponent("<script>x</script>")}&error_description=${encodeURIComponent('<img src="y">')}`,
		);
		const html = await res.text();

		expect(res.status).toBe(400);
		expect(html).not.toContain("<script>x</script>");
		expect(html).not.toContain('<img src="y">');
		expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
		expect(html).toContain("&lt;img src=&quot;y&quot;&gt;");
	});

	it("shows the account and profile names as text", async () => {
		const base = await startServer();
		const res = await fetch(`${base}/oauth/callback?code=c&state=s`);
		const html = await res.text();

		expect(res.status).toBe(200);
		expect(html).not.toContain("<i>dev</i>");
		expect(html).not.toContain("<b>work</b>");
		expect(html).toContain("&lt;i&gt;dev&lt;/i&gt;");
		expect(html).toContain("&lt;b&gt;work&lt;/b&gt;");
	});
});
