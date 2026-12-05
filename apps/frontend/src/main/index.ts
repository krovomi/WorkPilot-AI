// Polyfill CommonJS require for ESM compatibility
// This MUST be at the very top, before any imports that might trigger Sentry's
// require-in-the-middle hooks. Sentry's hooks expect require.cache to exist,
// which is only available in CommonJS. Without this, node-pty native module
// loading fails with "ReferenceError: require is not defined".
import { debugLog } from "../shared/utils/debug-logger";
import { createRequire } from "node:module";

// Make require globally available for Sentry's require-in-the-middle hooks.
// Not bound to a local `require`: electron-vite's ESM shim already declares
// one in the bundle (see __tests__/esm-dirname.test.ts).
globalThis.require = createRequire(import.meta.url);

import { accessSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
// Load .env file FIRST before any other imports that might use process.env
import { config } from "dotenv";
import { app } from "electron";
import { devEnvFilePaths } from "./dev-env-files";

// Load .env from centralized .env-files directory at project root, in
// development only: import.meta.dirname is out/main (compiled), so go up 4
// levels to reach the checkout. A packaged app has no checkout, and the directory it
// was launched from (process.cwd()) is anybody's: a `.env-files/.env` there
// would set variables every child process inherits.
const possibleEnvPaths = devEnvFilePaths(
	import.meta.dirname,
	process.cwd(),
	app.isPackaged,
);

for (const envPath of possibleEnvPaths) {
	if (existsSync(envPath)) {
		config({ path: envPath, quiet: true });
		break;
	}
}

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import http from "node:http";
import { electronApp, is, optimizer } from "@electron-toolkit/utils";
import {
	BrowserWindow,
	Menu,
	MenuItem,
	nativeImage,
	screen,
	session,
	shell,
} from "electron";
import {
	ADD_TO_DICTIONARY_LABELS,
	DEFAULT_APP_SETTINGS,
	DEFAULT_SPELL_CHECK_LANGUAGE,
	IPC_CHANNELS,
	SPELL_CHECK_LANGUAGE_MAP,
} from "../shared/constants";
import type { AppSettings, AuthFailureInfo } from "../shared/types";
import { AgentManager } from "./agent";
import { getAppLanguage, initAppLanguage } from "./app-language";
import { appLog, setupErrorLogging } from "./app-logger";
import { repairRegisteredProjects } from "./forge/copied-repo-repair";
import { initializeAppUpdater, stopPeriodicUpdates } from "./app-updater";
import { backendReloadArgs } from "./backend-reload-args";
import { isProfileAuthenticated } from "./claude-profile/profile-utils";
import { getUsageMonitor } from "./claude-profile/usage-monitor";
import {
	getClaudeProfileManager,
	initializeClaudeProfileManager,
} from "./claude-profile-manager";
import {
	configureToolsFromSettings,
	preWarmToolCache,
} from "./cli-tool-manager";
import {
	offerInterruptedTasksAtLaunch,
	offerServerInterruptedTasks,
} from "./ipc-handlers/task/interrupted-prompt";
import { pauseRunningTasksForShutdown } from "./ipc-handlers/task/interrupted-runs";
import { getSourceEnvPath } from "./ipc-handlers/settings-handlers";
import { stopAllPrFollowups } from "./ipc-handlers/task/pr-followup-handlers";
import { stopSplitMergeWatch } from "./ipc-handlers/task/split-merge-watch";
import { stopMergedWatch } from "./worktree-purge/merged-watch";
import { initializeUsageMonitorForwarding } from "./ipc-handlers/terminal-handlers";
import { setupIpcHandlers } from "./ipc-setup";
import { loadPersistedState, onServerSignedIn, restoreSession } from "./server-connection";
import {
	enforceWebviewPreferences,
	isPermissionGranted,
	isWebviewSourceAllowed,
} from "./security/webview-policy";
import {
	guardMcpAppFrames,
	registerMcpAppScheme,
	serveMcpAppScheme,
} from "./mcp-apps/register";
import { canUseDictationMicrophone } from "./security/dictation-permission";
import { initializeCredentialIntegration } from "./services/credential-integration";
import { selectLinuxPasswordStore } from "./linux-password-store";
import { ensureOllamaReady } from "./services/ollama-portable";
import { openExternalUrl } from "./open-external";
import { notificationService } from "./notification-service";
import { isMacOS, isWindows } from "./platform";
import { STREAM_ORIGINS_ENV, streamAllowedOrigins } from "./utils/stream-origins";
import {
	getProjectEnvPath,
	migrateProjectEnvSecrets,
	migrateRootEnvCicdKeys,
} from "./project-env-file";
import { ensureProjectEnvFilesIgnored } from "./project-initializer";
import { projectStore } from "./project-store";
import { pythonEnvManager } from "./python-env-manager";
import {
	getProfilesFilePath,
	migrateProfilesSecrets,
} from "./services/profile/profile-manager";
import { initSentryMain } from "./sentry";
import { armSmokeTest, isSmokeTest } from "./smoke-test";
import { forgeAccountsFilePath } from "./forge/forge-accounts";
import { aiAccountsFilePath } from "./ai-accounts/ai-accounts";
import {
	initSecretStorage,
	preloadAppKey,
	primeSecretFiles,
	setPlaintextSecretsRewriter,
} from "./secret-storage";
import {
	getSettingsPath,
	migrateSettingsSecrets,
	readSettingsFile,
	writeSettingsFile,
} from "./settings-utils";
import { teamBotConfigPath } from "./team-bot-config";
import {
	localBackendLaunchState,
	markLocalBackendFailed,
	markLocalBackendReady,
	markLocalBackendStarting,
} from "./local-backend-readiness";
import { watchSpawnedBackend } from "./local-backend-launch";
import {
	localBackendPort,
	localBackendUrl,
	settleLocalBackendPort,
} from "./local-backend-port";
import { migrateSourceEnvSecrets } from "./source-env";
import { TerminalManager } from "./terminal-manager";
import { guardMainWindow } from "./window-recovery";

// ─────────────────────────────────────────────────────────────────────────────
// Window sizing constants
// ─────────────────────────────────────────────────────────────────────────────
/** Preferred window width on startup */
const WINDOW_PREFERRED_WIDTH: number = 1400;
/** Preferred window height on startup */
const WINDOW_PREFERRED_HEIGHT: number = 900;
/** Absolute minimum window width (supports high DPI displays with scaling) */
const WINDOW_MIN_WIDTH: number = 800;
/** Absolute minimum window height (supports high DPI displays with scaling) */
const WINDOW_MIN_HEIGHT: number = 500;
/** Margin from screen edges to avoid edge-to-edge windows */
const WINDOW_SCREEN_MARGIN: number = 20;
/** Default screen dimensions used as fallback when screen.getPrimaryDisplay() fails */
const DEFAULT_SCREEN_WIDTH: number = 1920;
const DEFAULT_SCREEN_HEIGHT: number = 1080;

// Setup error logging early (captures uncaught exceptions)
setupErrorLogging();

// Initialize Sentry for error tracking (respects user's sentryEnabled setting)
initSentryMain();

/**
 * Load app settings synchronously (for use during startup).
 * This is a simple merge with defaults - no migrations or auto-detection.
 */
function loadSettingsSync(): AppSettings {
	const savedSettings = readSettingsFile();
	return { ...DEFAULT_APP_SETTINGS, ...savedSettings } as AppSettings;
}

/**
 * Clean up stale update metadata files from the redundant source updater system.
 *
 * The old "source updater" wrote .update-metadata.json files that could persist
 * across app updates and cause version display desync. This cleanup ensures
 * we use the actual bundled version from app.getVersion().
 */
function cleanupStaleUpdateMetadata(): void {
	const userData = app.getPath("userData");
	const stalePaths = [
		join(userData, "auto-claude-source"),
		join(userData, "backend-source"),
	];

	for (const stalePath of stalePaths) {
		if (existsSync(stalePath)) {
			try {
				rmSync(stalePath, { recursive: true, force: true });
				console.warn(`[main] Cleaned up stale update metadata: ${stalePath}`);
			} catch (e) {
				console.warn(
					`[main] Failed to clean up stale metadata at ${stalePath}:`,
					e,
				);
			}
		}
	}
}

// Get icon path based on platform
function getIconPath(): string {
	// In dev mode, import.meta.dirname is out/main, so we go up to project root then into resources
	// In production, resources are in the app's resources folder
	const resourcesPath = is.dev
		? join(import.meta.dirname, "../../resources")
		: join(process.resourcesPath);

	let iconName: string;
	if (isMacOS()) {
		// Use PNG in dev mode (works better), ICNS in production
		iconName = is.dev ? "icon-256.png" : "icon.icns";
	} else if (isWindows()) {
		iconName = "icon.ico";
	} else {
		iconName = "icon.png";
	}

	const iconPath = join(resourcesPath, iconName);
	return iconPath;
}

// Keep a global reference of the window object to prevent garbage collection
let mainWindow: BrowserWindow | null = null;
let agentManager: AgentManager | null = null;
let terminalManager: TerminalManager | null = null;
let backendProcess: ChildProcessWithoutNullStreams | null = null;
let streamingServerProcess: ChildProcessWithoutNullStreams | null = null;

// Re-entrancy guard for before-quit handler.
// The first before-quit call pauses quit for async cleanup, then calls app.quit() again.
// The second call sees isQuitting=true and allows quit to proceed immediately.
// Fixes: pty.node SIGABRT crash caused by environment teardown before PTY cleanup (GitHub #1469)
let isQuitting = false;

function getWorkAreaSize(): { width: number; height: number } {
	try {
		const display = screen.getPrimaryDisplay();
		// Validate the returned object has expected structure with valid dimensions
		if (
			display?.workAreaSize &&
			typeof display.workAreaSize.width === "number" &&
			typeof display.workAreaSize.height === "number" &&
			display.workAreaSize.width > 0 &&
			display.workAreaSize.height > 0
		) {
			return display.workAreaSize;
		} else {
			console.error(
				"[main] screen.getPrimaryDisplay() returned unexpected structure:",
				JSON.stringify(display),
			);
			return { width: DEFAULT_SCREEN_WIDTH, height: DEFAULT_SCREEN_HEIGHT };
		}
	} catch (error: unknown) {
		console.error(
			"[main] Failed to get primary display, using fallback dimensions:",
			error,
		);
		return { width: DEFAULT_SCREEN_WIDTH, height: DEFAULT_SCREEN_HEIGHT };
	}
}

function calculateWindowDimensions(workAreaSize: {
	width: number;
	height: number;
}) {
	// Calculate available space with a small margin to avoid edge-to-edge windows
	const availableWidth: number = workAreaSize.width - WINDOW_SCREEN_MARGIN;
	const availableHeight: number = workAreaSize.height - WINDOW_SCREEN_MARGIN;

	// Calculate actual dimensions (preferred, but capped to margin-adjusted available space)
	const width: number = Math.min(WINDOW_PREFERRED_WIDTH, availableWidth);
	const height: number = Math.min(WINDOW_PREFERRED_HEIGHT, availableHeight);

	// Ensure minimum dimensions don't exceed the actual initial window size
	const minWidth: number = Math.min(WINDOW_MIN_WIDTH, width);
	const minHeight: number = Math.min(WINDOW_MIN_HEIGHT, height);

	return { width, height, minWidth, minHeight };
}

function initializeSpellCheckLanguages(): void {
	// Initialize spell check languages
	const defaultSpellCheckLanguages = Object.keys(SPELL_CHECK_LANGUAGE_MAP);
	const availableSpellCheckLanguages =
		session.defaultSession.availableSpellCheckerLanguages;

	const validSpellCheckLanguages = defaultSpellCheckLanguages.filter((lang) =>
		availableSpellCheckLanguages.includes(lang),
	);

	let initialSpellCheckLanguages: string[];
	if (validSpellCheckLanguages.length > 0) {
		initialSpellCheckLanguages = validSpellCheckLanguages;
	} else {
		initialSpellCheckLanguages = availableSpellCheckLanguages.includes(
			DEFAULT_SPELL_CHECK_LANGUAGE,
		)
			? [DEFAULT_SPELL_CHECK_LANGUAGE]
			: [];
	}

	if (initialSpellCheckLanguages.length > 0) {
		session.defaultSession.setSpellCheckerLanguages(initialSpellCheckLanguages);
	} else {
		console.warn(
			"[SPELLCHECK] No spell check languages available on this system",
		);
	}
}

function setupContextMenu(mainWindow: BrowserWindow): void {
	// Handle context menu with spell check and standard editing options
	mainWindow?.webContents.on(
		"context-menu",
		(_event: Electron.Event, params: Electron.ContextMenuParams) => {
			const menu = new Menu();

			// Add spelling suggestions if there's a misspelled word
			if (params.misspelledWord) {
				for (const suggestion of params.dictionarySuggestions) {
					menu.append(
						new MenuItem({
							label: suggestion,
							click: () =>
								mainWindow?.webContents.replaceMisspelling(suggestion),
						}),
					);
				}

				if (params.dictionarySuggestions.length > 0) {
					menu.append(new MenuItem({ type: "separator" }));
				}

				// Use localized label for "Add to Dictionary" based on app language (not OS locale)
				// getAppLanguage() tracks the user's in-app language setting, updated via SPELLCHECK_SET_LANGUAGES IPC
				const addToDictionaryLabel =
					ADD_TO_DICTIONARY_LABELS[getAppLanguage()] ||
					ADD_TO_DICTIONARY_LABELS.en;
				menu.append(
					new MenuItem({
						label: addToDictionaryLabel,
						click: () =>
							mainWindow?.webContents.session.addWordToSpellCheckerDictionary(
								params.misspelledWord,
							),
					}),
				);

				menu.append(new MenuItem({ type: "separator" }));
			}

			// Standard editing options for editable fields
			// Using role without explicit label allows Electron to provide localized labels
			if (params.isEditable) {
				menu.append(
					new MenuItem({
						role: "cut",
						enabled: params.editFlags.canCut,
					}),
				);
				menu.append(
					new MenuItem({
						role: "copy",
						enabled: params.editFlags.canCopy,
					}),
				);
				menu.append(
					new MenuItem({
						role: "paste",
						enabled: params.editFlags.canPaste,
					}),
				);
				menu.append(
					new MenuItem({
						role: "selectAll",
						enabled: params.editFlags.canSelectAll,
					}),
				);
			} else if (params.selectionText?.trim()) {
				// Non-editable text selection (e.g., labels, paragraphs)
				// Use .trim() to avoid showing menu for whitespace-only selections
				menu.append(
					new MenuItem({
						role: "copy",
						enabled: params.editFlags.canCopy,
					}),
				);
			}

			// Only show menu if there are items
			if (menu.items.length > 0) {
				menu.popup();
			}
		},
	);
}

function setupExternalLinkHandler(mainWindow: BrowserWindow): void {
	// Handle external links with URL scheme allowlist for security
	// Note: Terminal links now use IPC via WebLinksAddon callback, but this handler
	// catches any other window.open() calls (e.g., from third-party libraries)
	const ALLOWED_URL_SCHEMES = new Set(["http:", "https:", "mailto:"]);

	// http(s) passe par `open-external`, qui porte les replis Linux ; `mailto:`
	// reste sur `shell.openExternal`, qui est le seul à savoir ouvrir un client
	// de messagerie — et que `openExternalUrl` refuse par schéma.
	const openAllowedUrl = (url: string, protocol: string): Promise<void> =>
		protocol === "mailto:" ? shell.openExternal(url) : openExternalUrl(url);
	mainWindow?.webContents.setWindowOpenHandler(
		(details: Electron.HandlerDetails) => {
			try {
				const url = new URL(details.url);
				if (!ALLOWED_URL_SCHEMES.has(url.protocol)) {
					console.warn(
						"[main] Blocked URL with disallowed scheme:",
						details.url,
					);
					return { action: "deny" };
				}

				// Hand the URL to the OS browser and DENY the in-app window.
				// Returning "allow" here would do both: open the user's browser
				// *and* let Electron create a second BrowserWindow rendering the
				// remote page inside the app — every external link opening twice,
				// with untrusted content hosted in our own process.
				//
				// Par `openExternalUrl` et non `shell.openExternal` : c'est le seul
				// chemin, et c'est lui qui porte les replis Linux. Un `window.open`
				// tombant ici sur une machine sans `xdg-utils` n'ouvrait rien et ne
				// disait rien.
				openAllowedUrl(details.url, url.protocol).catch((error) => {
					console.warn(
						"[main] Failed to open external URL:",
						details.url,
						error,
					);
				});
				return { action: "deny" };
			} catch {
				console.warn("[main] Blocked invalid URL:", details.url);
				return { action: "deny" };
			}
		},
	);

	// Top-level navigation guard. `setWindowOpenHandler` only covers
	// window.open()/target=_blank; a plain link, a form post or a
	// `location.href =` navigates the main window in place. Letting that
	// reach a remote origin would hand the preload bridge — and with it every
	// IPC handler — to a third-party page. In-app navigation (the dev server
	// in dev, file:// in production) is allowed; anything else is bounced to
	// the OS browser.
	mainWindow?.webContents.on("will-navigate", (event, targetUrl) => {
		let target: URL;
		try {
			target = new URL(targetUrl);
		} catch {
			event.preventDefault();
			console.warn("[main] Blocked navigation to invalid URL:", targetUrl);
			return;
		}

		try {
			const current = new URL(mainWindow?.webContents.getURL() || "");
			// file:// URLs all share the opaque "null" origin, so compare
			// protocols for the packaged app and origins for the dev server.
			const sameApp =
				target.protocol === "file:" && current.protocol === "file:"
					? true
					: target.origin === current.origin;
			if (sameApp) return;
		} catch {
			// No parseable current URL — treat the navigation as external.
		}

		event.preventDefault();
		console.warn("[main] Blocked in-app navigation to:", targetUrl);
		if (ALLOWED_URL_SCHEMES.has(target.protocol)) {
			openAllowedUrl(targetUrl, target.protocol).catch((error) => {
				console.warn("[main] Failed to open external URL:", targetUrl, error);
			});
		}
	});
}

/**
 * Branche la politique `<webview>` sur la fenêtre.
 *
 * La politique elle-même vit dans `security/webview-policy.ts` ; cette
 * fonction ne fait que la poser sur l'événement qu'Electron fournit.
 */
function setupWebviewGuards(mainWindow: BrowserWindow): void {
	mainWindow?.webContents.on(
		"will-attach-webview",
		(event, webPreferences, params) => {
			enforceWebviewPreferences(
				webPreferences as unknown as Record<string, unknown>,
			);

			if (!isWebviewSourceAllowed(params.src)) {
				console.warn("[main] Blocked webview src:", params.src);
				event.preventDefault();
			}
		},
	);
}

/**
 * Branche la politique de permissions sur la session par défaut.
 *
 * Les deux handlers sont nécessaires : `setPermissionRequestHandler` ne couvre
 * pas les vérifications synchrones (`navigator.permissions.query`, et
 * l'énumération des périphériques média), si bien qu'avec le premier seul une
 * page lirait « accordé » pour une permission que la demande refusera.
 */
function setupPermissionHandlers(): void {
	session.defaultSession.setPermissionRequestHandler(
		(contents, permission, callback, details) => {
			const allowed = isPermissionGranted(permission) || canUseDictationMicrophone(permission, contents === mainWindow?.webContents, details.isMainFrame, "mediaTypes" in details ? details.mediaTypes : undefined);
			if (!allowed) {
				console.warn("[main] Denied permission request:", permission);
			}
			callback(allowed);
		},
	);

	session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
		isPermissionGranted(permission) || canUseDictationMicrophone(permission, contents === mainWindow?.webContents, details.isMainFrame, details.mediaType ? [details.mediaType] : undefined),
	);
}

function createWindow(): void {
	// Get the primary display's work area (accounts for taskbar, dock, etc.)
	// Wrapped in try/catch to handle potential failures with fallback to safe defaults
	const workAreaSize = getWorkAreaSize();
	const { width, height, minWidth, minHeight } =
		calculateWindowDimensions(workAreaSize);

	// Create the browser window
	mainWindow = new BrowserWindow({
		width,
		height,
		minWidth,
		minHeight,
		show: false,
		autoHideMenuBar: true,
		titleBarStyle: "hiddenInset",
		trafficLightPosition: { x: 15, y: 10 },
		icon: getIconPath(),
		webPreferences: {
			preload: join(import.meta.dirname, "../preload/index.cjs"),
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			backgroundThrottling: false, // Prevent terminal lag when window loses focus
			spellcheck: true, // Enable spell check for text inputs
			webviewTag: true, // Required for App Emulator preview (bypasses X-Frame-Options)
		},
	});

	// Show window when ready to avoid visual flash
	mainWindow.on("ready-to-show", () => {
		mainWindow?.show();
	});

	// WORKPILOT_SMOKE_TEST=1: quit once the renderer has mounted (CI, release)
	armSmokeTest(mainWindow);
	// A dead renderer or a failed first load left the window white for good:
	// reload it within a budget and log why (window-recovery.ts, tested there;
	// this file starts the app on import and no unit test loads it).
	/* v8 ignore next */
	guardMainWindow(mainWindow);

	// Initialize spell check languages
	initializeSpellCheckLanguages();

	// Setup context menu and external link handlers
	setupContextMenu(mainWindow);
	setupExternalLinkHandler(mainWindow);
	setupWebviewGuards(mainWindow);
	guardMcpAppFrames(mainWindow);
	setupPermissionHandlers();

	// Load the renderer
	if (mainWindow) {
		if (is.dev && process.env.ELECTRON_RENDERER_URL) {
			mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
		} else {
			mainWindow.loadFile(join(import.meta.dirname, "../renderer/index.html"));
		}
	}

	// Open DevTools in development when asked (WORKPILOT_DEVTOOLS=1; F12
	// toggles them anyway). Opening them on every launch made Chromium log
	// "WebGL1 blocklisted" where the GPU is blocklisted (WSLg, VMs). Not in the
	// smoke test: it models the shipped app, and DevTools docking into the
	// closing window crashed it (F134).
	if (
		is.dev &&
		process.env.WORKPILOT_DEVTOOLS === "1" &&
		mainWindow &&
		!isSmokeTest()
	) {
		mainWindow.webContents.openDevTools({ mode: "right" });
	}

	// Clean up on close
	mainWindow.on("closed", () => {
		mainWindow = null;
	});
}

// Set app name before ready (for dock tooltip on macOS in dev mode)
app.setName("WorkPilot AI");
if (isMacOS()) {
	// Force the name to appear in dock on macOS
	app.name = "WorkPilot AI";
}

// Fix Windows GPU cache permission errors (0x5 Access Denied)
if (isWindows()) {
	app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
	app.commandLine.appendSwitch("disable-gpu-program-cache");
}

// Linux without a declared desktop (WSL…): use the running keyring, not basic_text
selectLinuxPasswordStore();
// WSL: unwrap the DPAPI-kept secrets key while Electron starts (secret-storage.ts)
preloadAppKey();

// MCP App views get a scheme of their own, with their own CSP; Electron only
// accepts the registration before ready (mcp-apps/view-protocol.ts).
registerMcpAppScheme();

// Fonction pour attendre que le backend soit prêt
async function waitForBackendReady(url: string, timeoutMs = 10000) {
	const start = Date.now();
	return new Promise<void>((resolve, reject) => {
		function check() {
			http
				.get(url, (res) => {
					if (res.statusCode && res.statusCode < 500) {
						resolve();
					} else {
						retry();
					}
				})
				.on("error", retry);
		}
		function retry() {
			if (Date.now() - start > timeoutMs) {
				reject(new Error("Backend API non disponible après attente."));
			} else {
				setTimeout(check, 400);
			}
		}
		check();
	});
}

/**
 * How long a backend this app spawned may take to answer. A cold start (the
 * first launch after an update compiles the whole backend; slower still under
 * WSL) takes tens of seconds: the former 10 s reported a backend that was only
 * starting as failed, with an error dialog.
 */
const BACKEND_START_TIMEOUT_MS = 90_000;

// Fonction pour lancer le backend si nécessaire
async function launchBackendIfNeeded() {
	try {
		await startBackend();
		markLocalBackendReady();
	} catch (err) {
		markLocalBackendFailed();
		throw err;
	}
}

async function startBackend() {
	// Lancé aussi quand l'app est connectée à un serveur WorkPilot : les
	// projets locaux et les outils propres à la machine (hooks, mémoire,
	// notifications) parlent à ce backend local, le serveur ne les sert pas.
	// Vérifie si le backend répond déjà
	const port = localBackendPort();
	const providersUrl = `${localBackendUrl()}/providers`;
	try {
		await waitForBackendReady(providersUrl, 1500);
		return;
	} catch {
		/* noop */
	}
	// Détermine le chemin Python dynamique via pythonEnvManager
	const backendDir = resolve(import.meta.dirname, "../../../backend");
	const pythonPath = pythonEnvManager.getPythonPath();
	if (!pythonPath || !existsSync(pythonPath)) {
		throw new Error(
			`[main] Python introuvable pour le backend : ${pythonPath || "inconnu"}\nVérifiez que le venv est bien créé et initialisé.`,
		);
	}
	const providerApiModule = "provider_api:app";
	// main/index.ts is never loaded by a unit test (it starts the app on
	// import); the arguments are tested in backend-reload-args.test.ts.
	/* v8 ignore next */
	const reloadArgs = backendReloadArgs(backendDir, is.dev);
	backendProcess = spawn(
		pythonPath,
		[
			"-m",
			"uvicorn",
			providerApiModule,
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			...reloadArgs,
		],
		{
			cwd: backendDir,
			stdio: "pipe",
			detached: false,
			env: { ...process.env, UVICORN_CMD: "1" },
		},
	);
	const spawned = backendProcess;
	spawned.once("exit", () => {
		if (backendProcess === spawned) backendProcess = null;
	});
	// Attend qu'il soit prêt. S'il s'arrête avant, un autre backend a pu prendre
	// le port entre-temps (celui de `pnpm run dev`) : local-backend-launch.ts.
	const { exited } = watchSpawnedBackend(spawned, port, () =>
		waitForBackendReady(providersUrl, 1500).then(
			() => true,
			() => false,
		),
	);
	await Promise.race([
		waitForBackendReady(providersUrl, BACKEND_START_TIMEOUT_MS),
		exited,
	]);
}

async function ensureBackendLaunched() {
	if (pythonEnvManager.isEnvReady()) {
		try {
			await launchBackendIfNeeded();
		} catch (err: unknown) {
			const { dialog } = require("electron");
			const errorMessage = err instanceof Error ? err.message : String(err);
			dialog.showErrorBox(
				"Erreur lancement backend LLM",
				"Impossible de démarrer le backend LLM (FastAPI) automatiquement.\n" +
					errorMessage,
			);
		}
	} else {
		// No Python, no backend: the views waiting for it stop waiting.
		const onEnvError = () => {
			if (localBackendLaunchState() === "pending") markLocalBackendFailed();
		};
		pythonEnvManager.once("error", onEnvError);
		pythonEnvManager.once("ready", async () => {
			pythonEnvManager.off("error", onEnvError);
			try {
				await launchBackendIfNeeded();
			} catch (err: unknown) {
				const { dialog } = require("electron");
				const errorMessage = err instanceof Error ? err.message : String(err);
				dialog.showErrorBox(
					"Erreur lancement backend LLM",
					"Impossible de démarrer le backend LLM (FastAPI) automatiquement.\n" +
						errorMessage,
				);
			}
		});
	}
}

// Launch streaming WebSocket server as a background process
async function launchStreamingServer() {
	const backendDir = resolve(import.meta.dirname, "../../../backend");
	const pythonPath = pythonEnvManager.getPythonPath();
	if (!pythonPath || !existsSync(pythonPath)) {
		console.warn("[main] Cannot start streaming server: Python not found");
		return;
	}

	// Check if port 8765 is already in use (server might already be running)
	try {
		const net = await import("node:net");
		const isPortFree = await new Promise<boolean>((resolvePort) => {
			const tester = net
				.createServer()
				.once("error", () => resolvePort(false))
				.once("listening", () => {
					tester.close();
					resolvePort(true);
				})
				.listen(8765, "127.0.0.1");
		});
		if (!isPortFree) {
			return;
		}
	} catch {
		// If port check fails, try to start anyway
	}

	streamingServerProcess = spawn(
		pythonPath,
		["-m", "cli.main", "--streaming-server"],
		{
			cwd: backendDir,
			stdio: "pipe",
			detached: false,
			env: {
				...process.env,
				[STREAM_ORIGINS_ENV]: streamAllowedOrigins(
					process.env,
					is.dev ? process.env.ELECTRON_RENDERER_URL : undefined,
				),
			},
		},
	);

	streamingServerProcess.stdout?.on("data", (_data: Buffer) => {
		/* intentionally empty */
	});
	streamingServerProcess.stderr?.on("data", (data: Buffer) => {
		console.warn("[streaming-server]", data.toString().trim());
	});
	streamingServerProcess.on("exit", (code) => {
		console.warn(`[streaming-server] Process exited with code ${code}`);
		streamingServerProcess = null;
	});
}

async function ensureStreamingServerLaunched() {
	if (pythonEnvManager.isEnvReady()) {
		try {
			await launchStreamingServer();
		} catch (err) {
			console.warn("[main] Failed to start streaming server:", err);
		}
	} else {
		pythonEnvManager.once("ready", async () => {
			try {
				await launchStreamingServer();
			} catch (err) {
				console.warn("[main] Failed to start streaming server:", err);
			}
		});
	}
}

// Initialisation du PythonEnvManager en arrière-plan (NON bloquant).
//
// Auparavant en top-level `await`, ce qui suspendait TOUTE l'évaluation du
// module principal — donc avant même app.whenReady() et l'affichage de la
// fenêtre — pendant la vérification de l'environnement Python (jusqu'à ~28s à
// froid après un `pnpm run build`). On lance l'init sans l'attendre : la
// fenêtre s'affiche immédiatement, et tout ce qui dépend de Python
// (backend FastAPI, serveur de streaming) attend déjà l'event "ready"
// (cf. ensureBackendLaunched / ensureStreamingServerLaunched), donc rien ne
// requiert que l'init soit terminée de façon synchrone ici.
const backendSourcePath = resolve(import.meta.dirname, "../../../backend");
pythonEnvManager
	.initialize(backendSourcePath)
	.then((status) => debugLog("[main] PythonEnvManager status:", status))
	.catch((err) =>
		console.error(
			"[main] Erreur lors de l'initialisation du PythonEnvManager:",
			err,
		),
	);

// Clear cache on Windows to prevent permission errors from stale cache
async function clearWindowsCache() {
	if (!isWindows()) {
		return;
	}

	try {
		await session.defaultSession.clearCache();
	} catch (err) {
		console.warn("[main] Failed to clear cache:", err);
	}
}

// Set dock icon on macOS
async function setupMacOSDockIcon() {
	if (!isMacOS()) {
		return;
	}

	const iconPath = getIconPath();
	try {
		const icon = nativeImage.createFromPath(iconPath);
		if (!icon.isEmpty()) {
			app.dock?.setIcon(icon);
		}
	} catch (e) {
		console.warn("Could not set dock icon:", e);
	}
}

// The files whose `enc:` secrets are decrypted ahead at launch.
function appSecretFiles(): string[] {
	return [
		getSettingsPath(),
		getProfilesFilePath(),
		join(app.getPath("userData"), "config", "claude-profiles.json"),
		teamBotConfigPath(),
		forgeAccountsFilePath(),
		aiAccountsFilePath(),
	];
}

function envSecretFiles(): string[] {
	const files: string[] = [];
	try {
		for (const project of projectStore.getProjects()) {
			const envPath = getProjectEnvPath(project);
			if (envPath) files.push(envPath);
		}
		const { envPath } = getSourceEnvPath();
		if (envPath) files.push(envPath);
	} catch (error) {
		console.warn("[main] Could not list the project .env files:", error);
	}
	return files;
}

// Encrypt the secrets settings.json, profiles.json, each project's
// .workpilot/.env and the backend's .env still hold in clear. Without OS
// encryption they stay as they are and the UI warns the user, as it does for
// the secrets the backend must read from a file itself.
async function migrateSecretsAtRest(): Promise<void> {
	try {
		if (migrateSettingsSecrets()) {
			console.warn("[main] settings.json: secrets kept in clear rewritten");
		}
		if (await migrateProfilesSecrets()) {
			console.warn("[main] profiles.json: secrets kept in clear rewritten");
		}
		const projects = projectStore.getProjects();
		// CI/CD trigger settings first: they move into .workpilot/.env, encrypted.
		const rootEnvFiles = migrateRootEnvCicdKeys(projects);
		if (rootEnvFiles > 0) {
			console.warn(
				`[main] CI/CD settings moved from the root .env to .workpilot/.env in ${rootEnvFiles} project(s)`,
			);
		}
		const projectEnvFiles = migrateProjectEnvSecrets(projects);
		if (projectEnvFiles > 0) {
			console.warn(
				`[main] .workpilot/.env: tokens kept in clear rewritten in ${projectEnvFiles} project(s)`,
			);
		}
		// A forge repository copied from another project into a project's
		// settings is cleared (one git call per project, off the launch path;
		// copied-repo-repair.ts, tested there: no unit test loads this file).
		/* v8 ignore next 3 */
		void repairRegisteredProjects(projects, app.getAppPath()).catch((error) =>
			console.warn("[main] Could not check the projects' forge repositories:", error),
		);
		// One git call per project: off the launch path, which only needs
		// the files encrypted before anything reads them.
		void ensureProjectEnvFilesIgnored(projects).catch((error) =>
			console.warn("[main] Could not check .workpilot/.env is ignored:", error),
		);
		const { envPath, readByBackend } = getSourceEnvPath();
		if (envPath && migrateSourceEnvSecrets({ envPath, readByBackend })) {
			console.warn("[main] backend .env: secrets kept in clear rewritten");
		}
	} catch (error) {
		console.warn("[main] Failed to encrypt stored secrets:", error);
	}
}

// Load and validate settings for agent manager configuration
function loadAndValidateSettings() {
	try {
		// Through settings-utils, the one reader that decrypts secret fields
		// (and the one writer that encrypts them back).
		const settings = readSettingsFile() as Partial<AppSettings> | undefined;
		if (!settings) return; // No settings file yet — expected on first run
		let validAutoBuildPath = settings.autoBuildPath;

		// Validate and migrate autoBuildPath if it exists
		if (validAutoBuildPath) {
			validAutoBuildPath = validateAndMigrateAutoBuildPath(
				validAutoBuildPath,
				settings,
			);
		}

		// Configure agent manager if we have valid settings
		if (settings.pythonPath || validAutoBuildPath) {
			debugLog("[main] Configuring AgentManager with settings:", {
				pythonPath: settings.pythonPath,
				autoBuildPath: validAutoBuildPath,
			});
			agentManager?.configure(settings.pythonPath, validAutoBuildPath);
		}
	} catch (error: unknown) {
		// ENOENT means no settings file yet - that's fine, use defaults
		if (
			error &&
			typeof error === "object" &&
			"code" in error &&
			error.code === "ENOENT"
		) {
			// No settings file, use defaults - this is expected on first run
		} else {
			console.warn(
				"[main] Failed to load settings for agent configuration:",
				error,
			);
		}
	}
}

// Validate and migrate autoBuildPath - must contain runners/spec_runner.py
function validateAndMigrateAutoBuildPath(
	autoBuildPath: string,
	settings: Partial<AppSettings>,
): string | undefined {
	const specRunnerPath = join(autoBuildPath, "runners", "spec_runner.py");
	let specRunnerExists = false;

	try {
		accessSync(specRunnerPath);
		specRunnerExists = true;
	} catch {
		// File doesn't exist or isn't accessible
	}

	if (specRunnerExists) {
		return autoBuildPath;
	}

	// Migration: Try to fix stale paths from old project structure
	// Old structure: /path/to/project/auto-claude
	// New structure: /path/to/project/apps/backend
	if (
		autoBuildPath.endsWith("/auto-claude") ||
		autoBuildPath.endsWith(String.raw`\auto-claude`)
	) {
		const basePath = autoBuildPath.replace(/[/\\]auto-claude$/, "");
		const correctedPath = join(basePath, "apps", "backend");
		const correctedSpecRunnerPath = join(
			correctedPath,
			"runners",
			"spec_runner.py",
		);

		let correctedPathExists = false;
		try {
			accessSync(correctedSpecRunnerPath);
			correctedPathExists = true;
		} catch {
			// Corrected path doesn't exist
		}

		if (correctedPathExists) {
			settings.autoBuildPath = correctedPath;

			// Save the corrected setting - we're the only process modifying settings at startup
			try {
				writeSettingsFile(settings);
			} catch (writeError) {
				console.warn(
					"[main] Failed to save migrated autoBuildPath:",
					writeError,
				);
			}

			return correctedPath;
		}
	}

	console.warn(
		"[main] Configured autoBuildPath is invalid (missing runners/spec_runner.py), will use auto-detection:",
		autoBuildPath,
	);
	return undefined; // Let auto-detection find the correct path
}

// ... (rest of the code remains the same)

/**
 * Offer (or resume, or leave, per Settings › Agents) the Kanban builds that
 * were running when WorkPilot last stopped — closed, crashed or killed. See
 * `interrupted-prompt.ts`.
 */
function resumeInterruptedTasksWhenReady(): void {
	const manager = agentManager;
	if (!manager) return;
	const run = () => {
		offerInterruptedTasksAtLaunch(manager, () => mainWindow).catch((error) => {
			appLog.warn("[main] Could not offer interrupted tasks:", error);
		});
	};
	const webContents = mainWindow?.webContents;
	if (webContents?.isLoading()) {
		webContents.once("did-finish-load", run);
	} else {
		run();
	}
	// Server mode: the runs the team server stopped, once a session is signed in.
	onServerSignedIn(() => {
		offerServerInterruptedTasks(manager, () => mainWindow).catch((error) => {
			appLog.warn("[main] Could not offer the server's interrupted runs:", error);
		});
	});
}

// Initialize profile manager and handle migrated profiles
async function initializeProfileManager() {
	try {
		await initializeClaudeProfileManager();

		// Only start monitoring if window is still available (app not quitting)
		if (mainWindow) {
			// Setup event forwarding from usage monitor to renderer
			initializeUsageMonitorForwarding(mainWindow);

			// Start the usage monitor (uses unified OperationRegistry for proactive restart)
			const usageMonitor = getUsageMonitor();
			usageMonitor.start();
			debugLog(
				"[main] Usage monitor initialized and started (after profile load)",
			);

			// Handle migrated profiles
			handleMigratedProfiles();
		}
	} catch (error) {
		console.warn("[main] Failed to initialize profile manager:", error);
		// Fallback: try starting usage monitor anyway (might use defaults)
		if (mainWindow) {
			initializeUsageMonitorForwarding(mainWindow);
			const usageMonitor = getUsageMonitor();
			usageMonitor.start();
		}
	}
}

// Handle migrated profiles that need re-authentication
function handleMigratedProfiles() {
	const profileManager = getClaudeProfileManager();
	const migratedProfileIds = profileManager.getMigratedProfileIds();
	const activeProfile = profileManager.getActiveProfile();

	if (migratedProfileIds.length === 0) {
		return;
	}

	console.warn(
		"[main] Found migrated profiles that need re-authentication:",
		migratedProfileIds,
	);

	// Check ALL migrated profiles for valid credentials, not just the active one
	// This prevents stale migrated flags from triggering unnecessary re-auth prompts
	// when the user switches to a different profile later
	for (const profileId of migratedProfileIds) {
		const profile = profileManager.getProfile(profileId);
		if (profile && isProfileAuthenticated(profile)) {
			// Credentials are valid - clear the migrated flag
			console.warn(
				"[main] Migrated profile has valid credentials via file fallback, clearing migrated flag:",
				profile.name,
			);
			profileManager.clearMigratedProfile(profileId);
		}
	}

	// Re-check if the active profile still needs re-auth after clearing valid ones
	const remainingMigratedIds = profileManager.getMigratedProfileIds();
	if (mainWindow && remainingMigratedIds.includes(activeProfile.id)) {
		// Active profile still needs re-auth - show the modal
		mainWindow.webContents.once("did-finish-load", () => {
			// Small delay to ensure stores are initialized
			setTimeout(() => {
				const authFailureInfo: AuthFailureInfo = {
					profileId: activeProfile.id,
					profileName: activeProfile.name,
					failureType: "missing",
					message: `Profile "${activeProfile.name}" was migrated to an isolated directory and needs re-authentication.`,
					detectedAt: new Date(),
				};
				console.warn(
					"[main] Sending auth failure for migrated active profile:",
					activeProfile.name,
				);
				mainWindow?.webContents.send(
					IPC_CHANNELS.CLAUDE_AUTH_FAILURE,
					authFailureInfo,
				);
			}, 1000);
		});
	}
}

// Initialize app updater based on environment
function initializeAppUpdaterIfNeeded() {
	if (!mainWindow) {
		return;
	}

	// Log debug mode status
	const isDebugMode = process.env.DEBUG === "true";
	if (isDebugMode) {
		console.warn("[main] ========================================");
		console.warn("[main] DEBUG MODE ENABLED (DEBUG=true)");
		console.warn("[main] ========================================");
	}

	// Initialize app auto-updater (only in production, or when DEBUG_UPDATER is set)
	const forceUpdater = process.env.DEBUG_UPDATER === "true";
	if (app.isPackaged || forceUpdater) {
		// Load settings to get beta updates preference
		const settings = loadSettingsSync();
		const betaUpdates = settings.betaUpdates ?? false;

		initializeAppUpdater(mainWindow, betaUpdates);
		console.warn("[main] App auto-updater initialized");

		const betaUpdatesStatus = betaUpdates ? "enabled" : "disabled";
		console.warn(`[main] Beta updates: ${betaUpdatesStatus}`);
		if (forceUpdater && !app.isPackaged) {
			console.warn("[main] Updater forced in dev mode via DEBUG_UPDATER=true");
			console.warn("[main] Note: Updates won't actually work in dev mode");
		}
	} else {
		debugLog(
			"[main] App auto-updater disabled in development (DEBUG_UPDATER=true forces it; updates only work in packaged builds)",
		);
	}
}

/**
 * Auto-start the local Ollama server at app startup when Ollama is the selected
 * provider, so the daemon is already listening (on 127.0.0.1) by the time the
 * user launches a task — instead of the first run surfacing a spurious "Ollama
 * ne répond pas". Fully non-blocking and best-effort: a failure is logged and
 * the per-task ensureLocalServerIfNeeded still runs as a fallback. We only act
 * when Ollama is actually selected so users on other providers never get a
 * background server they didn't ask for.
 */
function autoStartOllamaIfSelected(): void {
	try {
		const settings = readSettingsFile();
		const provider = (
			settings?.selectedProvider as string | undefined
		)?.toLowerCase();
		if (provider !== "ollama") return;
		const baseUrl =
			((settings?.globalOllamaApiUrl as string) || "").trim() ||
			"http://127.0.0.1:11434";
		ensureOllamaReady(baseUrl, () => {
			/* no progress stream at startup */
		})
			.then((res) => {
				if (!res.success) {
					console.warn("[main] Ollama auto-start at startup failed:", res.error);
				}
			})
			.catch((err) => {
				console.warn("[main] Ollama auto-start error:", err);
			});
	} catch (err) {
		console.warn("[main] autoStartOllamaIfSelected error:", err);
	}
}

// Initialize the application
async function main() {
	await app.whenReady();
	// Set app user model id for Windows
	electronApp.setAppUserModelId("com.workpilotai.app");

	// Clear cache on Windows to prevent permission errors from stale cache
	await clearWindowsCache();

	// Initialize app language from OS locale for main process i18n (context menus)
	initAppLanguage();

	// Clean up stale update metadata from the old source updater system
	// This prevents version display desync after electron-updater installs a new version
	cleanupStaleUpdateMetadata();

	// Set dock icon on macOS
	await setupMacOSDockIcon();

	// Serve the MCP App views the task panel frames
	serveMcpAppScheme();

	// Default open or close DevTools by F12 in development
	// and ignore CommandOrControl + R in production.
	app.on("browser-window-created", (_, window) => {
		optimizer.watchWindowShortcuts(window);
	});

	// Secrets at rest: probe the keyring and decrypt what is on disk with the
	// async safeStorage API, before anything reads those files.
	await initSecretStorage(appSecretFiles());
	// The banner's "retry" (WSL) rewrites what is still in clear the same way.
	setPlaintextSecretsRewriter(migrateSecretsAtRest);
	// Listing these reads settings.json, decrypted ahead by now.
	await primeSecretFiles(envSecretFiles());

	// Multi-user server mode: restore persisted connection (mode, URL,
	// encrypted refresh token) before anything queries the backend.
	await loadPersistedState();
	restoreSession().catch((err) =>
		console.warn("[main] Could not restore server session:", err),
	);

	// Initialize agent manager
	agentManager = new AgentManager();

	// Secrets at rest: earlier versions wrote API keys in clear. Encrypt them
	// now that safeStorage is ready, before anything else reads or rewrites
	// them (docs/architecture/secrets-at-rest.md).
	await migrateSecretsAtRest();

	// Load and validate settings for agent manager configuration
	loadAndValidateSettings();

	// Initialize terminal manager
	terminalManager = new TerminalManager(() => mainWindow);

	// Setup IPC handlers (pass pythonEnvManager for Python path management)
	setupIpcHandlers(
		agentManager,
		terminalManager,
		() => mainWindow,
		pythonEnvManager,
	);

	// Initialize credential integration to load Windsurf usage data from local cache
	initializeCredentialIntegration().catch((error) => {
		console.warn("[main] Failed to initialize credential integration:", error);
	});

	// The backend's port, before anything calls it: 9000 unless BACKEND_PORT
	// names another, or another program holds 9000 (local-backend-port.ts).
	const portChoice = await settleLocalBackendPort();
	if (portChoice?.movedFrom !== undefined) {
		console.warn(
			`[main] Port ${portChoice.movedFrom} is held by a program that is not a WorkPilot backend: the local backend uses port ${portChoice.port}.`,
		);
	}

	// The window opens before the backend answers: views that ask it at mount
	// wait for this launch instead of reporting it unreachable.
	markLocalBackendStarting();

	// Create window
	createWindow();

	// Pre-warm CLI tool cache in background (non-blocking)
	// This ensures CLI detection is done before user needs it
	// Include all commonly used tools to prevent sync blocking on first use
	// The user's CLI paths first, so the pre-warm detects what settings ask for
	// and a later settings read does not clear it.
	configureToolsFromSettings(loadSettingsSync());
	setImmediate(() => {
		preWarmToolCache(["claude", "git", "gh", "python"]).catch((error) => {
			console.warn("[main] Failed to pre-warm CLI cache:", error);
		});
	});

	// Bring up the local Ollama server in the background when it's the selected
	// provider, so it's ready before the first task (non-blocking, best-effort).
	setImmediate(() => autoStartOllamaIfSelected());

	// Initialize profile manager and handle migrated profiles
	await initializeProfileManager();

	// The builds the last exit interrupted are offered to resume. After
	// the profile manager (Claude builds need their credentials) and once the
	// window has loaded, so the resumed runs' events reach the Kanban.
	resumeInterruptedTasksWhenReady();

	// Initialize app updater based on environment
	initializeAppUpdaterIfNeeded();

	// macOS: re-create window when dock icon is clicked
	app.on("activate", () => {
		if (BrowserWindow.getAllWindows().length === 0) {
			createWindow();
		}
	});

	try {
		await ensureBackendLaunched();
	} catch (err: unknown) {
		const { dialog } = require("electron");
		const errorMessage = err instanceof Error ? err.message : String(err);
		dialog.showErrorBox(
			"Erreur lancement backend LLM",
			"Impossible de démarrer le backend LLM (FastAPI) automatiquement.\n" +
				errorMessage +
				"\nVérifiez que le venv Python et les dépendances sont bien installés.",
		);
		// On continue, mais le frontend affichera une erreur si l'API n'est pas disponible
	}

	// Start streaming WebSocket server for live coding feature
	ensureStreamingServerLaunched().catch((err) => {
		console.warn("[main] Streaming server launch failed (non-critical):", err);
	});
}

// Arrêt propre du backend et du streaming server à la fermeture de l'app
app.on("will-quit", () => {
	if (streamingServerProcess) {
		try {
			streamingServerProcess.kill();
		} catch {
			/* noop */
		}
		streamingServerProcess = null;
	}
	if (backendProcess) {
		try {
			backendProcess.kill();
		} catch {
			/* noop */
		}
		backendProcess = null;
	}
});

// Quit when all windows are closed (except on macOS)
app.on("window-all-closed", () => {
	if (!isMacOS()) {
		app.quit();
	}
});

// Cleanup before quit — uses event.preventDefault() to allow async PTY cleanup
// before the JS environment tears down. Without this, pty.node's native
// ThreadSafeFunction callbacks fire after teardown, causing SIGABRT (GitHub #1469).
app.on("before-quit", (event) => {
	// Re-entrancy guard: the second app.quit() call (after cleanup) must pass through
	if (isQuitting) {
		return;
	}
	isQuitting = true;
	// Written to main.log: the next launch can then tell a close from a crash.
	appLog.info("[main] Quitting: pausing running tasks and stopping agents");

	// Pause quit to perform async cleanup
	event.preventDefault();

	// Stop synchronous services immediately
	stopPeriodicUpdates();
	stopAllPrFollowups();
	stopSplitMergeWatch();
	stopMergedWatch();

	const usageMonitor = getUsageMonitor();
	usageMonitor.stop();
	console.warn("[main] Usage monitor stopped");
	notificationService.stop();

	// Perform async cleanup, then allow quit to proceed
	(async () => {
		try {
			// Kill all running agent processes — after recording which Kanban
			// builds were running, so the next launch resumes them where they
			// stopped instead of leaving them "stuck" (interrupted-runs.ts).
			if (agentManager) {
				pauseRunningTasksForShutdown(agentManager);
				await agentManager.killAll();
			}

			// Kill all terminal processes — waits for PTY exit with bounded timeout
			if (terminalManager) {
				await terminalManager.killAll();
			}
		} catch (error) {
			console.error("[main] Error during pre-quit cleanup:", error);
		} finally {
			// Always allow quit to proceed, even if cleanup fails
			app.quit();
		}
	})();
});

// Launch the application.
// Wrapped in a regular function (not top-level await) so that the app.on() event
// handlers above are already registered before main() starts. Using top-level await
// would block handler registration until main() resolves, causing Electron to quit
// if the window closes during startup (before-quit / window-all-closed not yet active).
function startApp(): void {
	main().catch((err) => {
		console.error("[main] Fatal error during app initialization:", err);
	});
}
startApp();

// Note: Uncaught exceptions and unhandled rejections are now
// logged by setupErrorLogging() in app-logger.ts
