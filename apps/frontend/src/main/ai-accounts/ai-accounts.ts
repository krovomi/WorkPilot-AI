/**
 * The AI accounts saved for the whole app: several API-key accounts per
 * provider, one of them the provider's default. The default account's key is
 * the one the credential manager hands to tasks, connection tests and views
 * (`ai-account-key.ts`); a provider with no default keeps the key typed on its
 * own page (the "main key").
 *
 * `<userData>/config/ai-accounts.json`, written whole (temporary file then
 * rename), mode 0600; each key is stored as `secret-storage.ts` decides
 * (`enc:` with a keyring). Only the main process reads it: the renderer gets
 * `AiAccountView`, which says whether a key is set and nothing more (rule S6).
 * A key always goes to its provider's own endpoint, never to a URL the
 * renderer names.
 *
 * A coding-agent CLI's account (`login-specs.ts`) holds no key: it is a folder
 * the main process creates under `<userData>/config/ai-account-homes/`, where
 * the CLI keeps its own sign-in. Deleting the account deletes the folder.
 *
 * An AWS account is a key pair and a region (`KEY_PAIR_PROVIDERS`): the access
 * key id is its key, the secret is stored the same way beside it.
 *
 * An Azure OpenAI account (`ENDPOINT_PROVIDERS`) names its resource and its
 * deployments. The endpoint must be an Azure OpenAI host, and the key is bound
 * to it: moving an account to another resource takes a new key, so a saved
 * key never goes to a URL it was not typed for.
 */

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import {
	isAzureDeployment,
	normalizeAzureOpenAIEndpoint,
	parseAzureDeployments,
} from "../../shared/constants/azure-openai";
import {
	AI_ACCOUNT_PROVIDERS,
	type AiAccountInput,
	type AiAccountView,
	DEFAULT_AWS_REGION,
	ENDPOINT_PROVIDERS,
	isAwsRegion,
	KEY_PAIR_PROVIDERS,
} from "../../shared/types/ai-accounts";
import { decryptSecret, encryptSecret } from "../secret-storage";
import { unmaskSecret } from "../utils/masked-secret";
import { isLoginProvider, LOGIN_SPECS } from "./login-specs";

export const MAX_AI_ACCOUNTS = 100;
const MAX_NAME = 80;
const MAX_KEY = 4096;

interface StoredAccount {
	id: string;
	provider: string;
	name: string;
	/** As written to disk: `enc:` ciphertext, or clear without a keyring. */
	apiKey?: string;
	/** A CLI sign-in account: its folder, created by the main process. */
	home?: string;
	/** A key-pair account (AWS): its secret, stored like `apiKey`, and its region. */
	secretKey?: string;
	region?: string;
	/** An endpoint account (Azure OpenAI): its v1 API root and deployments. */
	endpoint?: string;
	deployments?: string[];
	createdAt: string;
	keySetAt?: string;
}

interface StoredFile {
	accounts: StoredAccount[];
	defaults: Record<string, string>;
}

export function isAiAccountProvider(value: unknown): value is string {
	return typeof value === "string" && AI_ACCOUNT_PROVIDERS.includes(value);
}

/** A provider with accounts: API keys, or a CLI's sign-ins. */
function isAnyAccountProvider(value: unknown): value is string {
	return isAiAccountProvider(value) || isLoginProvider(value);
}

/** Text without control characters, trimmed and bounded. */
function clean(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	let kept = "";
	for (const char of value) {
		const code = char.charCodeAt(0);
		if (code > 0x1f && code !== 0x7f) kept += char;
	}
	return kept.trim().slice(0, max);
}

/** A key typed in the renderer: undefined (none, or the mask), else checked. */
function typedKey(value: unknown): string | undefined {
	const typed = unmaskSecret(typeof value === "string" ? value : undefined);
	const key = typed === undefined ? undefined : clean(typed, MAX_KEY + 1);
	if (key !== undefined && key.length > MAX_KEY) throw new Error("Key too long");
	if (key !== undefined && /\s/.test(key)) throw new Error("Invalid key");
	return key || undefined;
}

/** An AWS region typed in the renderer: undefined when blank, else a region name. */
function typedRegion(value: unknown): string | undefined {
	const region = clean(value, 40).toLowerCase();
	if (!region) return undefined;
	if (!isAwsRegion(region)) throw new Error("Invalid region");
	return region;
}

/** An endpoint typed in the renderer: undefined when blank, else an Azure OpenAI v1 root. */
function typedEndpoint(value: unknown): string | undefined {
	if (typeof value !== "string" || !value.trim()) return undefined;
	const endpoint = normalizeAzureOpenAIEndpoint(clean(value, 2048));
	if (!endpoint) throw new Error("Invalid endpoint");
	return endpoint;
}

/** A stored endpoint as written by `typedEndpoint` (a file edited by hand may say otherwise). */
function isStoredEndpoint(value: unknown): boolean {
	return value === undefined || (typeof value === "string" && normalizeAzureOpenAIEndpoint(value) === value);
}

function isStoredDeployments(value: unknown): boolean {
	return value === undefined || (Array.isArray(value) && value.every(isAzureDeployment));
}

function isStoredAccount(value: unknown): value is StoredAccount {
	if (!value || typeof value !== "object") return false;
	const account = value as Record<string, unknown>;
	return (
		typeof account.id === "string" &&
		isAnyAccountProvider(account.provider) &&
		typeof account.name === "string" &&
		typeof account.createdAt === "string" &&
		(account.apiKey === undefined || typeof account.apiKey === "string") &&
		(account.home === undefined || typeof account.home === "string") &&
		(account.secretKey === undefined || typeof account.secretKey === "string") &&
		(account.region === undefined || isAwsRegion(account.region)) &&
		isStoredEndpoint(account.endpoint) &&
		isStoredDeployments(account.deployments) &&
		(account.keySetAt === undefined || typeof account.keySetAt === "string")
	);
}

function viewOf({
	apiKey,
	home,
	secretKey,
	region,
	endpoint,
	deployments,
	...account
}: StoredAccount): AiAccountView {
	const spec = LOGIN_SPECS[account.provider];
	if (ENDPOINT_PROVIDERS.includes(account.provider)) {
		const target = { ...(endpoint ? { endpoint } : {}), deployments: deployments ?? [] };
		return { ...account, hasKey: Boolean(apiKey && endpoint), kind: "key", ...target };
	}
	if (KEY_PAIR_PROVIDERS.includes(account.provider)) {
		const pair = { hasSecret: Boolean(secretKey), region: region ?? DEFAULT_AWS_REGION };
		return { ...account, hasKey: Boolean(apiKey && secretKey), kind: "key", ...pair };
	}
	if (!spec) return { ...account, hasKey: Boolean(apiKey), kind: "key" };
	return { ...account, hasKey: false, kind: "login", signedIn: home ? spec.signedIn(home) : false };
}

export class AiAccountStore {
	constructor(private readonly filePath: string) {}

	/** Where the CLI accounts' folders live. */
	private get homesRoot(): string {
		return path.join(path.dirname(this.filePath), "ai-account-homes");
	}

	/** `home` when it is a folder of `homesRoot` (a file edited by hand may say otherwise). */
	private ownHome(home: string | undefined): string | undefined {
		if (!home) return undefined;
		const relative = path.relative(this.homesRoot, path.resolve(home));
		return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? home : undefined;
	}

	private read(): StoredFile {
		if (!existsSync(this.filePath)) return { accounts: [], defaults: {} };
		try {
			const parsed = JSON.parse(readFileSync(this.filePath, "utf-8")) as {
				accounts?: unknown;
				defaults?: unknown;
			};
			const accounts = Array.isArray(parsed.accounts)
				? parsed.accounts
						.filter(isStoredAccount)
						.map((account) => ({ ...account, home: this.ownHome(account.home) }))
				: [];
			const defaults: Record<string, string> = {};
			if (parsed.defaults && typeof parsed.defaults === "object") {
				for (const [provider, id] of Object.entries(parsed.defaults)) {
					// A default only names an account of its own provider.
					if (accounts.some((a) => a.id === id && a.provider === provider)) {
						defaults[provider] = id as string;
					}
				}
			}
			return { accounts, defaults };
		} catch {
			return { accounts: [], defaults: {} };
		}
	}

	private write(file: StoredFile): void {
		mkdirSync(path.dirname(this.filePath), { recursive: true });
		const temporary = `${this.filePath}.tmp`;
		writeFileSync(temporary, `${JSON.stringify({ version: 1, ...file }, null, 2)}\n`, {
			encoding: "utf-8",
			mode: 0o600,
		});
		renameSync(temporary, this.filePath);
	}

	list(): AiAccountView[] {
		return this.read().accounts.map(viewOf);
	}

	defaults(): Record<string, string> {
		return this.read().defaults;
	}

	get(id: string): AiAccountView | undefined {
		return this.list().find((account) => account.id === id);
	}

	/** The account's key in clear, or undefined (none, or not decryptable now). */
	keyOf(id: string): string | undefined {
		const stored = this.read().accounts.find((account) => account.id === id)?.apiKey;
		return stored ? decryptSecret(stored) : undefined;
	}

	/** A key-pair account's secret in clear and its region, or undefined. */
	pairOf(id: string): { secretKey: string; region: string } | undefined {
		const account = this.read().accounts.find((candidate) => candidate.id === id);
		const secretKey = account?.secretKey ? decryptSecret(account.secretKey) : undefined;
		return account && secretKey ? { secretKey, region: account.region ?? DEFAULT_AWS_REGION } : undefined;
	}

	/** An endpoint account's resource and deployments, or undefined. */
	targetOf(id: string): { endpoint: string; deployments: string[] } | undefined {
		const account = this.read().accounts.find((candidate) => candidate.id === id);
		return account?.endpoint ? { endpoint: account.endpoint, deployments: account.deployments ?? [] } : undefined;
	}

	/** The default account of `provider`, with its key in clear, or undefined. */
	defaultOf(provider: string): { account: AiAccountView; apiKey: string } | undefined {
		const id = this.read().defaults[provider];
		if (!id) return undefined;
		const account = this.get(id);
		const apiKey = this.keyOf(id);
		return account && apiKey ? { account, apiKey } : undefined;
	}

	/** The folder of `provider`'s default CLI account, when it has signed in. */
	defaultHomeOf(provider: string): string | undefined {
		const id = this.read().defaults[provider];
		const account = this.read().accounts.find((candidate) => candidate.id === id);
		return account?.home && viewOf(account).signedIn ? account.home : undefined;
	}

	/** Creates (no id) or updates an account; throws a short reason when refused. */
	save(input: AiAccountInput): AiAccountView {
		if (!input || typeof input !== "object" || !isAnyAccountProvider(input.provider)) {
			throw new Error("Invalid provider");
		}
		const name = clean(input.name, MAX_NAME);
		if (!name) throw new Error("A name is required");
		if (isLoginProvider(input.provider)) return this.saveLogin(input.provider, name, input.id);
		const apiKey = typedKey(input.apiKey);
		const pair = KEY_PAIR_PROVIDERS.includes(input.provider);
		const secretKey = pair ? typedKey(input.secretKey) : undefined;
		const region = pair ? typedRegion(input.region) : undefined;
		const target = ENDPOINT_PROVIDERS.includes(input.provider);
		const endpoint = target ? typedEndpoint(input.endpoint) : undefined;
		const deployments =
			target && input.deployments !== undefined ? parseAzureDeployments(input.deployments) : undefined;

		const file = this.read();
		const now = new Date().toISOString();
		if (input.id === undefined) {
			if (!apiKey) throw new Error("A key is required");
			if (pair && !secretKey) throw new Error("A secret key is required");
			if (target && !endpoint) throw new Error("An endpoint is required");
			if (file.accounts.length >= MAX_AI_ACCOUNTS) throw new Error("Too many accounts");
			const created: StoredAccount = {
				id: randomUUID(),
				provider: input.provider,
				name,
				apiKey: encryptSecret(apiKey),
				...(secretKey ? { secretKey: encryptSecret(secretKey) } : {}),
				...(pair ? { region: region ?? DEFAULT_AWS_REGION } : {}),
				...(target ? { endpoint, deployments: deployments ?? [] } : {}),
				createdAt: now,
				keySetAt: now,
			};
			this.write({ ...file, accounts: [...file.accounts, created] });
			return viewOf(created);
		}

		const index = file.accounts.findIndex((account) => account.id === input.id);
		if (index < 0) throw new Error("Account not found");
		const existing = file.accounts[index];
		if (existing.provider !== input.provider) throw new Error("Invalid provider");
		// The key is bound to its endpoint: another resource takes a new key.
		if (endpoint && endpoint !== existing.endpoint && !apiKey) {
			throw new Error("A new key is required for a new endpoint");
		}
		const updated: StoredAccount = {
			...existing,
			name,
			...(apiKey ? { apiKey: encryptSecret(apiKey), keySetAt: now } : {}),
			...(secretKey ? { secretKey: encryptSecret(secretKey), keySetAt: now } : {}),
			...(region ? { region } : {}),
			...(endpoint ? { endpoint } : {}),
			...(deployments ? { deployments } : {}),
		};
		file.accounts[index] = updated;
		this.write(file);
		return viewOf(updated);
	}

	/** A CLI account: created with a folder of its own, then only renamed. */
	private saveLogin(provider: string, name: string, id: string | undefined): AiAccountView {
		const file = this.read();
		if (id === undefined) {
			if (file.accounts.length >= MAX_AI_ACCOUNTS) throw new Error("Too many accounts");
			const newId = randomUUID();
			const home = path.join(this.homesRoot, provider, newId);
			mkdirSync(home, { recursive: true, mode: 0o700 });
			const created: StoredAccount = { id: newId, provider, name, home, createdAt: new Date().toISOString() };
			this.write({ ...file, accounts: [...file.accounts, created] });
			return viewOf(created);
		}
		const existing = file.accounts.find((account) => account.id === id);
		if (!existing) throw new Error("Account not found");
		if (existing.provider !== provider) throw new Error("Invalid provider");
		existing.name = name;
		this.write(file);
		return viewOf(existing);
	}

	/** The folder of a CLI account, for its sign-in terminal. */
	homeOf(id: string): string | undefined {
		return this.read().accounts.find((account) => account.id === id)?.home;
	}

	/** Whether `home` is the folder of one of `provider`'s CLI accounts. */
	isLoginHome(provider: string, home: string): boolean {
		return this.read().accounts.some((account) => account.provider === provider && account.home === home);
	}

	/**
	 * Makes `id` the default account of `provider`; null goes back to the key
	 * typed on the provider's own page (a CLI: the sign-in of the system).
	 */
	setDefault(provider: string, id: string | null): void {
		if (!isAnyAccountProvider(provider)) throw new Error("Invalid provider");
		const file = this.read();
		if (id === null) {
			delete file.defaults[provider];
		} else {
			const account = file.accounts.find((candidate) => candidate.id === id);
			if (!account || account.provider !== provider) throw new Error("Account not found");
			if (isLoginProvider(provider)) {
				if (!viewOf(account).signedIn) throw new Error("This account is not signed in");
			} else if (!viewOf(account).hasKey) {
				throw new Error("This account has no key");
			}
			file.defaults[provider] = id;
		}
		this.write(file);
	}

	/**
	 * Deletes an account, and a CLI account's folder with the sign-in in it; a
	 * provider whose default it was goes back to its main key.
	 */
	delete(id: string): boolean {
		const file = this.read();
		const accounts = file.accounts.filter((account) => account.id !== id);
		if (accounts.length === file.accounts.length) return false;
		const home = file.accounts.find((account) => account.id === id)?.home;
		if (home) rmSync(home, { recursive: true, force: true });
		const defaults = Object.fromEntries(
			Object.entries(file.defaults).filter(([, account]) => account !== id),
		);
		this.write({ accounts, defaults });
		return true;
	}
}

let defaultStore: AiAccountStore | null = null;

/** Where the app keeps its AI accounts (also primed at startup by `index.ts`). */
export function aiAccountsFilePath(): string {
	return path.join(app.getPath("userData"), "config", "ai-accounts.json");
}

/** The app's store, under `<userData>/config`. */
export function aiAccountStore(): AiAccountStore {
	defaultStore ??= new AiAccountStore(aiAccountsFilePath());
	return defaultStore;
}

/** Points the app's store at another file (tests). */
export function setAiAccountStoreForTests(store: AiAccountStore | null): void {
	defaultStore = store;
}
