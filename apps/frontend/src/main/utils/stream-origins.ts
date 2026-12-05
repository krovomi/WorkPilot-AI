/**
 * The browser origins the local streaming server (`ws://127.0.0.1:8765`)
 * admits, for the process main starts (`--streaming-server`).
 *
 * The renderer is the only page that opens it: a `file://` page once
 * packaged, the dev server's page in development. Any other page served on
 * a local port (a project's own dev server) is not the app. A list the
 * person set in `WORKPILOT_WS_ALLOWED_ORIGINS` is kept as written.
 */

export const STREAM_ORIGINS_ENV = "WORKPILOT_WS_ALLOWED_ORIGINS";

export function streamAllowedOrigins(
	env: NodeJS.ProcessEnv,
	devServerUrl: string | undefined,
): string {
	const configured = env[STREAM_ORIGINS_ENV];
	if (configured?.trim()) return configured;
	const origins = ["file://"];
	if (devServerUrl) {
		try {
			const { protocol, origin } = new URL(devServerUrl);
			if (protocol === "http:" || protocol === "https:") origins.push(origin);
		} catch {
			// Not a URL: no dev page to admit.
		}
	}
	return origins.join(",");
}
