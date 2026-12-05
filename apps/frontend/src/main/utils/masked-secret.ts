/**
 * The two directions of MASKED_SECRET (shared/constants/secrets.ts): what the
 * main process hands the renderer in place of a stored secret, and what a
 * value sent back by the renderer means. The renderer is not trusted (rule
 * S6): it learns that a secret is set, never its value.
 */
import { MASKED_SECRET, MASKED_SECRET_CHAR } from "../../shared/constants";

/** `value` as the renderer may see it: the mask when set, unchanged when empty. */
export function maskSecret<T extends string | undefined | null>(
	value: T,
): T | string {
	return value ? MASKED_SECRET : value;
}

/**
 * What a secret sent back by the renderer means: undefined (keep the stored
 * value) for the mask, or the text typed after or around it.
 */
export function unmaskSecret(value: string | undefined): string | undefined {
	if (typeof value !== "string" || !value.includes(MASKED_SECRET_CHAR)) {
		return value;
	}
	const typed = value.replaceAll(MASKED_SECRET_CHAR, "");
	return typed === "" ? undefined : typed;
}

/**
 * The same URL for a stored secret: a secret kept behind the mask only goes
 * back to the host it was saved for, never to one the renderer names.
 */
export function sameEndpoint(a: string | undefined, b: string | undefined): boolean {
	const normalize = (url: string | undefined) =>
		(url ?? "").trim().replace(/\/+$/, "").toLowerCase();
	return normalize(a) === normalize(b);
}

/** A stored secret and the `.env` key of the address it is sent to. */
export interface SecretEndpoint {
	secret: string;
	endpoint: string;
	/** Where the secret goes when no address is set (GitLab: gitlab.com). */
	defaultEndpoint?: string;
}

/** What a settings save is told when it would send a kept secret elsewhere. */
export const SECRET_FOR_NEW_ADDRESS = "Enter the token again for the new address";

/**
 * The first secret of `pairs` that `after` keeps exactly as `before` stored
 * it while its address changes, or null. A secret kept behind the mask only
 * goes back to the address it was saved for; one saved with no address (and
 * no default) is not bound to any yet.
 */
export function secretKeptForNewAddress(
	pairs: readonly SecretEndpoint[],
	before: Readonly<Record<string, string | undefined>>,
	after: Readonly<Record<string, string | undefined>>,
): string | null {
	for (const { secret, endpoint, defaultEndpoint } of pairs) {
		const stored = before[secret];
		if (!stored || after[secret] !== stored) continue;
		const from = before[endpoint]?.trim() || defaultEndpoint;
		if (!from) continue;
		const to = after[endpoint]?.trim() || defaultEndpoint;
		if (!sameEndpoint(from, to)) return secret;
	}
	return null;
}
