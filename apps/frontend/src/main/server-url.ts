/** `raw` when it is an http(s) URL without credentials, else null. */
export function serverUrlFrom(raw: unknown): string | null {
	if (typeof raw !== "string" || !raw.trim() || raw.length > 2000) return null;
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return null;
	if (url.username || url.password) return null;
	return raw.trim().replace(/\/+$/, "");
}
