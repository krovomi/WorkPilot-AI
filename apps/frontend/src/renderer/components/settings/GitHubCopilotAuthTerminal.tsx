import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerminal } from "@xterm/xterm";
import { useCallback, useEffect, useRef, useState } from "react";
import "@xterm/xterm/css/xterm.css";
import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "../../lib/utils";
import { TerminalAuthLinkBar } from "../terminal/TerminalAuthLinkBar";
import { attachTerminalInteractions } from "../terminal/terminal-interactions";
import { useTerminalAuthUrl } from "../terminal/use-terminal-auth-url";
import { Button } from "../ui/button";

// Debug logging - only active when DEBUG=true (npm run dev:debug)
const DEBUG = typeof process !== "undefined" && process.env?.DEBUG === "true";
const debugLog = (...args: unknown[]) => {
	if (DEBUG) console.warn("[GitHubCopilotAuthTerminal:DEBUG]", ...args);
};

interface GitHubCopilotAuthTerminalProps {
	/** Terminal ID for this auth session */
	terminalId: string;
	/** Profile name being authenticated */
	profileName: string;
	/** Callback when terminal is closed */
	onClose: () => void;
	/** Callback when authentication succeeds */
	onAuthSuccess?: (username?: string) => void;
	/** Callback when authentication fails */
	onAuthError?: (error: string) => void;
}

/**
 * Embedded terminal component for GitHub Copilot authentication.
 * Shows a minimal terminal where users can run gh auth login to authenticate.
 * Automatically detects authentication success via terminal output monitoring.
 * This component mimics the exact behavior of AuthTerminal but for GitHub Copilot.
 */
export function GitHubCopilotAuthTerminal({
	terminalId,
	profileName,
	onClose,
	onAuthSuccess,
	onAuthError,
}: GitHubCopilotAuthTerminalProps) {
	const { t } = useTranslation("common");
	const terminalRef = useRef<HTMLDivElement>(null);
	const xtermRef = useRef<XTerminal | null>(null);
	const fitAddonRef = useRef<FitAddon | null>(null);
	const isCreatedRef = useRef(false);
	const cleanupFnsRef = useRef<(() => void)[]>([]);
	const loginSentRef = useRef(false); // Track if gh auth login was already sent
	const loginTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Track setTimeout for cleanup
	const successTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Track success auto-close timeout for cleanup
	const authCompletedRef = useRef(false); // Track if auth has already completed to prevent race conditions
	// Closed before the terminal was created: the terminal created afterwards is
	// destroyed at once instead of being left running.
	const unmountedRef = useRef(false);

	const [status, setStatus] = useState<
		"connecting" | "ready" | "authenticating" | "success" | "error"
	>("connecting");
	const [authUsername, setAuthUsername] = useState<string | undefined>();
	const [errorMessage, setErrorMessage] = useState<string | undefined>();

	// L'URL de connexion (le flux « device code » de GitHub en affiche une),
	// relue depuis ce que le terminal affiche.
	const { authUrl, scanForAuthUrl } = useTerminalAuthUrl(xtermRef);

	// Refs to track current status/username for exit handler closure
	const statusRef = useRef(status);
	const authUsernameRef = useRef(authUsername);
	statusRef.current = status;
	authUsernameRef.current = authUsername;

	debugLog("Component render", {
		terminalId,
		status,
		isCreated: isCreatedRef.current,
		loginSent: loginSentRef.current,
	});

	// Initialize xterm. The effects run in this order, so the two below always
	// find the terminal this one made.
	useEffect(() => {
		// The container is rendered unconditionally.
		const host = terminalRef.current as HTMLDivElement;

		const xterm = new XTerminal({
			cursorBlink: true,
			fontSize: 13,
			fontFamily:
				"ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
			theme: {
				background: "hsl(var(--card))",
				foreground: "hsl(var(--card-foreground))",
				cursor: "hsl(var(--primary))",
				selectionBackground: "hsl(var(--accent))",
			},
			allowProposedApi: true,
		});

		const fitAddon = new FitAddon();

		xterm.loadAddon(fitAddon);
		// Liens ouverts par `openExternal`, plus Ctrl/Cmd+C, Ctrl+V et OSC 52 :
		// le code d'appareil affiché ici n'existe que pour être copié.
		attachTerminalInteractions(xterm, "GitHubCopilotAuthTerminal");
		xterm.open(host);

		// Initial fit
		setTimeout(() => {
			try {
				fitAddon.fit();
			} catch {
				// Ignore fit errors
			}
		}, 100);

		xtermRef.current = xterm;
		fitAddonRef.current = fitAddon;

		return () => {
			xterm.dispose();
			xtermRef.current = null;
			fitAddonRef.current = null;
		};
	}, []);

	// Create the PTY terminal
	useEffect(() => {
		if (isCreatedRef.current) return;

		const createTerminal = async () => {
			const xterm = xtermRef.current as XTerminal;
			const fitAddon = fitAddonRef.current as FitAddon;

			try {
				// Fit to get proper dimensions
				fitAddon.fit();
				const cols = xterm.cols;
				const rows = xterm.rows;

				console.warn(
					"[GitHubCopilotAuthTerminal] Creating terminal:",
					terminalId,
					{ cols, rows },
				);

				// Create terminal with GitHub Copilot CLI environment
				// The terminal ID pattern (copilot-auth-*) tells the
				// integration handler which CLI is being used
				const result = await window.electronAPI.createTerminal({
					id: terminalId,
					cols,
					rows,
					skipOAuthToken: true, // Don't inject existing token for auth terminals
					env: {
						// Add any GitHub Copilot specific environment variables if needed
					},
				});

				if (!result.success) {
					console.error(
						"[GitHubCopilotAuthTerminal] Failed to create terminal:",
						result.error,
					);
					setStatus("error");
					const errorMsg =
						result.error || t("githubCopilot.authTerminal.failedToCreate");
					setErrorMessage(errorMsg);
					onAuthError?.(errorMsg);
					return;
				}

				if (unmountedRef.current) {
					window.electronAPI.destroyTerminal(terminalId).catch(console.error);
					return;
				}
				isCreatedRef.current = true;
				setStatus("ready");

				// Show instructions
				const titleText = t("githubCopilot.authTerminal.instructionTitle");
				const step1Text = t("githubCopilot.authTerminal.step1");
				const step2Text = t("githubCopilot.authTerminal.step2");
				const step3Text = t("githubCopilot.authTerminal.step3");

				xterm.writeln(
					"\x1b[1;36m╔════════════════════════════════════════════════════════════╗\x1b[0m",
				);
				xterm.writeln(
					`\x1b[1;36m║\x1b[0m   \x1b[1m${titleText}\x1b[0m${" ".repeat(Math.max(0, 60 - titleText.length - 3))}\x1b[1;36m║\x1b[0m`,
				);
				xterm.writeln(
					"\x1b[1;36m╠════════════════════════════════════════════════════════════╣\x1b[0m",
				);
				xterm.writeln(
					"\x1b[1;36m║\x1b[0m                                                            \x1b[1;36m║\x1b[0m",
				);
				xterm.writeln(
					`\x1b[1;36m║\x1b[0m   \x1b[33m1.\x1b[0m ${step1Text}${" ".repeat(Math.max(0, 60 - step1Text.length - 6))}\x1b[1;36m║\x1b[0m`,
				);
				xterm.writeln(
					`\x1b[1;36m║\x1b[0m   \x1b[33m2.\x1b[0m ${step2Text}${" ".repeat(Math.max(0, 60 - step2Text.length - 6))}\x1b[1;36m║\x1b[0m`,
				);
				xterm.writeln(
					`\x1b[1;36m║\x1b[0m   \x1b[33m3.\x1b[0m ${step3Text}${" ".repeat(Math.max(0, 60 - step3Text.length - 6))}\x1b[1;36m║\x1b[0m`,
				);
				xterm.writeln(
					"\x1b[1;36m║\x1b[0m                                                            \x1b[1;36m║\x1b[0m",
				);
				xterm.writeln(
					"\x1b[1;36m╚════════════════════════════════════════════════════════════╝\x1b[0m",
				);
				xterm.writeln("");

				// Pre-fill the terminal with 'gh auth login' command
				// Wait a moment for the shell prompt to be ready, then send the command
				// (without carriage return so user must press Enter)
				// Guard: only send once per component lifecycle
				if (!loginSentRef.current) {
					debugLog("Scheduling gh auth login pre-fill", {
						terminalId,
						delay: 500,
					});
					loginTimeoutRef.current = setTimeout(() => {
						// Double-check guard in case of race conditions
						if (!loginSentRef.current) {
							loginSentRef.current = true;
							debugLog("Sending gh auth login pre-fill NOW", { terminalId });
							window.electronAPI.sendTerminalInput(terminalId, "gh auth login");
						} else {
							debugLog("SKIPPED gh auth login pre-fill (already sent)", {
								terminalId,
							});
						}
					}, 500);
				} else {
					debugLog("SKIPPED scheduling gh auth login pre-fill (already sent)", {
						terminalId,
					});
				}

				console.warn(
					"[GitHubCopilotAuthTerminal] Terminal created successfully",
				);
			} catch (error) {
				console.error(
					"[GitHubCopilotAuthTerminal] Error creating terminal:",
					error,
				);
				setStatus("error");
				const errorMsg =
					error instanceof Error
						? error.message
						: t("githubCopilot.authTerminal.unknownError");
				setErrorMessage(errorMsg);
				onAuthError?.(errorMsg);
			}
		};

		createTerminal();
		// eslint-disable-next-line react-hooks/exhaustive-deps -- terminalId is stable for auth terminal lifecycle
	}, [terminalId, onAuthError, t]);

	// Setup terminal event listeners
	useEffect(() => {
		debugLog("Setting up event listeners effect", { terminalId });
		const xterm = xtermRef.current as XTerminal;

		// Handle terminal output
		const unsubOutput = window.electronAPI.onTerminalOutput((id, data) => {
			if (id === terminalId) {
				xterm.write(data);
				scanForAuthUrl();

				// Monitor output for authentication success/failure
				debugLog("Terminal output received:", data);

				// Check for authentication success indicators
				// `gh auth login` ends on "Logged in as <user>"; `gh auth status`
				// says "Logged in to github.com account <user>".
				if (
					data.includes("Logged in as") ||
					data.includes("Logged in to") ||
					data.includes("Authentication complete") ||
					data.includes("Authentication successful")
				) {
					if (!authCompletedRef.current) {
						authCompletedRef.current = true;
						debugLog("Authentication success detected", { terminalId });

						// "Logged in as octocat" or "Logged in to github.com account octocat"
						const username = /\b(?:as|account)\s+([\w-]+)/.exec(data)?.[1];
						setAuthUsername(username);

						setStatus("success");
						onAuthSuccess?.(username);

						// Auto-close after a brief delay to show success UI
						successTimeoutRef.current = setTimeout(() => {
							if (isCreatedRef.current) {
								window.electronAPI
									.destroyTerminal(terminalId)
									.catch(console.error);
								isCreatedRef.current = false;
							}
							onClose();
						}, 1500);
					}
				}

				// Check for authentication failure indicators. A failure does not end
				// the session: the person can run the login again in this terminal.
				if (
					data.includes("Authentication failed") ||
					data.includes("Error:") ||
					data.includes("Failed to authenticate")
				) {
					if (!authCompletedRef.current) {
						debugLog("Authentication failure detected", { terminalId });
						setStatus("error");
						const errorMsg =
							data.split("Error:")[1]?.trim() ||
							t("githubCopilot.authTerminal.authFailed");
						setErrorMessage(errorMsg);
						onAuthError?.(errorMsg);
					}
				}

				// Update status when authentication process starts (again)
				if (
					data.includes("gh auth login") ||
					data.includes("What is your preferred protocol")
				) {
					if (statusRef.current === "ready" || statusRef.current === "error") {
						setStatus("authenticating");
					}
				}
			}
		});
		cleanupFnsRef.current.push(unsubOutput);

		// Handle terminal input - log user keystrokes for debugging
		const inputDisposable = xterm.onData((data) => {
			// Log Enter key presses and significant input
			if (data === "\r" || data === "\n") {
				debugLog("User pressed ENTER", {
					terminalId,
					status: statusRef.current,
				});
			} else if (data.length > 1) {
				debugLog("User input (paste or special)", {
					terminalId,
					dataLength: data.length,
				});
			}
			window.electronAPI.sendTerminalInput(terminalId, data);
		});

		// Handle terminal exit
		const unsubExit = window.electronAPI.onTerminalExit((id, exitCode) => {
			if (id === terminalId) {
				console.warn(
					"[GitHubCopilotAuthTerminal] Terminal exited:",
					exitCode,
					"status:",
					statusRef.current,
				);
				debugLog("Terminal exit event", {
					terminalId,
					exitCode,
					currentStatus: statusRef.current,
					loginSent: loginSentRef.current,
					willTransitionToSuccess:
						statusRef.current === "authenticating" && exitCode === 0,
				});

				// If we were in authenticating status and terminal exits with code 0,
				// that means the user completed the authentication successfully
				if (
					statusRef.current === "authenticating" &&
					exitCode === 0 &&
					!authCompletedRef.current
				) {
					authCompletedRef.current = true;
					debugLog("Transitioning from authenticating to success", {
						terminalId,
					});
					setStatus("success");
					onAuthSuccess?.(authUsernameRef.current);

					// Auto-close after a brief delay to show success UI
					successTimeoutRef.current = setTimeout(() => {
						if (isCreatedRef.current) {
							window.electronAPI
								.destroyTerminal(terminalId)
								.catch(console.error);
							isCreatedRef.current = false;
						}
						onClose();
					}, 1500);
				}
				// Don't close automatically on error - let user see any error messages
			}
		});
		cleanupFnsRef.current.push(unsubExit);

		return () => {
			debugLog("Cleaning up event listeners", { terminalId });
			inputDisposable.dispose();
			cleanupFnsRef.current.forEach((fn) => fn());
			cleanupFnsRef.current = [];
		};
	}, [terminalId, onAuthSuccess, onAuthError, onClose, scanForAuthUrl, t]);

	// Handle resize
	useEffect(() => {
		const handleResize = () => {
			if (fitAddonRef.current && xtermRef.current) {
				try {
					fitAddonRef.current.fit();
					const cols = xtermRef.current.cols;
					const rows = xtermRef.current.rows;
					window.electronAPI.resizeTerminal(terminalId, cols, rows);
				} catch {
					// Ignore resize errors
				}
			}
		};

		window.addEventListener("resize", handleResize);

		// Initial resize after a brief delay
		const timer = setTimeout(handleResize, 200);

		return () => {
			window.removeEventListener("resize", handleResize);
			clearTimeout(timer);
		};
	}, [terminalId]);

	// Cleanup terminal on unmount
	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
			debugLog("Component unmounting", {
				terminalId,
				isCreated: isCreatedRef.current,
				loginSent: loginSentRef.current,
				hasLoginTimeout: !!loginTimeoutRef.current,
				hasSuccessTimeout: !!successTimeoutRef.current,
			});
			// Clear pending login timeout if component unmounts before it fires
			if (loginTimeoutRef.current) {
				debugLog("Clearing pending login timeout", { terminalId });
				clearTimeout(loginTimeoutRef.current);
				loginTimeoutRef.current = null;
			}
			// Clear pending success timeout if component unmounts before it fires
			if (successTimeoutRef.current) {
				debugLog("Clearing pending success timeout", { terminalId });
				clearTimeout(successTimeoutRef.current);
				successTimeoutRef.current = null;
			}
			if (isCreatedRef.current) {
				debugLog("Destroying terminal", { terminalId });
				window.electronAPI.destroyTerminal(terminalId).catch(console.error);
			}
		};
	}, [terminalId]);

	const handleClose = useCallback(() => {
		if (isCreatedRef.current) {
			window.electronAPI.destroyTerminal(terminalId).catch(console.error);
			isCreatedRef.current = false;
		}
		onClose();
	}, [terminalId, onClose]);

	return (
		<div className="flex flex-col h-full border border-border rounded-lg overflow-hidden bg-card">
			{/* Header */}
			<div className="flex items-center justify-between px-3 py-2 border-b border-border bg-muted/30">
				<div className="flex items-center gap-2">
					{status === "connecting" && (
						<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
					)}
					{status === "ready" && (
						<div className="h-2 w-2 rounded-full bg-warning animate-pulse" />
					)}
					{status === "authenticating" && (
						<div className="h-2 w-2 rounded-full bg-info animate-pulse" />
					)}
					{status === "success" && (
						<CheckCircle2 className="h-4 w-4 text-success" />
					)}
					{status === "error" && (
						<AlertCircle className="h-4 w-4 text-destructive" />
					)}
					<span className="text-sm font-medium">
						{status === "connecting" &&
							t("githubCopilot.authTerminal.connecting")}
						{status === "ready" &&
							t("githubCopilot.authTerminal.authenticate", { profileName })}
						{status === "authenticating" &&
							t("githubCopilot.authTerminal.completeSetup", { profileName })}
						{status === "success" &&
							(authUsername
								? t("githubCopilot.authTerminal.authenticatedAs", {
										username: authUsername,
									})
								: t("githubCopilot.authTerminal.authenticated"))}
						{status === "error" && t("githubCopilot.authTerminal.authError")}
					</span>
				</div>
				<Button
					variant="ghost"
					size="icon"
					onClick={handleClose}
					aria-label={t("buttons.close")}
					className="h-6 w-6"
				>
					<X className="h-4 w-4" />
				</Button>
			</div>

			{/* Terminal area */}
			<div
				ref={terminalRef}
				className={cn(
					"flex-1 min-h-[200px]",
					status === "success" && "opacity-50",
				)}
				style={{ padding: "8px" }}
			/>

			{/* Lien de connexion, tant que l'authentification n'a pas abouti */}
			{authUrl && status !== "success" && (
				<TerminalAuthLinkBar key={authUrl} url={authUrl} />
			)}

			{/* Status bar */}
			{status === "authenticating" && (
				<div className="px-3 py-2 border-t border-border bg-info/10">
					<p className="text-sm text-info">
						{t("githubCopilot.authTerminal.authenticatingMessage")}
					</p>
				</div>
			)}
			{status === "success" && (
				<div className="px-3 py-2 border-t border-border bg-success/10">
					<p className="text-sm text-success">
						{t("githubCopilot.authTerminal.successMessage")}
					</p>
				</div>
			)}
			{status === "error" && errorMessage && (
				<div className="px-3 py-2 border-t border-border bg-destructive/10">
					<p className="text-sm text-destructive">{errorMessage}</p>
				</div>
			)}
		</div>
	);
}
