/**
 * Window interface extensions for Electron APIs
 */

declare global {
	interface Window {
		electronAPI: {

			// Self-Healing API
			selfHealing: {
				getDashboard(
					projectPath: string,
				): Promise<{ success: boolean; data?: unknown }>;
				getIncidents(
					projectPath: string,
					mode?: string,
				): Promise<{ success: boolean; data?: unknown[] }>;
				cicdConfig(
					projectPath: string,
					config: Record<string, unknown>,
				): Promise<{ success: boolean; config?: unknown; error?: string }>;
				productionConfig(
					projectPath: string,
					config: Record<string, unknown>,
				): Promise<{ success: boolean; error?: string }>;
				proactiveScan(
					projectPath: string,
				): Promise<{ success: boolean; error?: string }>;
				proactiveConfig(
					projectPath: string,
					config: Record<string, unknown>,
				): Promise<{ success: boolean; error?: string }>;
				triggerFix(
					projectPath: string,
					incidentId: string,
				): Promise<{ success: boolean; error?: string }>;
				dismissIncident(
					projectPath: string,
					incidentId: string,
				): Promise<{ success: boolean; error?: string }>;
				retryIncident(
					projectPath: string,
					incidentId: string,
				): Promise<{ success: boolean; error?: string }>;
				bisectIncident(
					projectPath: string,
					incidentId: string,
					goodSha?: string,
				): Promise<
					import("../shared/types/self-healing").BisectRequestResult
				>;
				onBisectProgress(
					callback: (
						data: import("../shared/types/self-healing").BisectProgressEvent,
					) => void,
				): () => void;
			};
		};
		DEBUG?: boolean;
	}

	var DEBUG: boolean;
}

// Electron webview JSX element type
declare namespace JSX {
	interface IntrinsicElements {
		webview: React.DetailedHTMLProps<
			React.HTMLAttributes<HTMLElement>,
			HTMLElement
		> & {
			src?: string;
			partition?: string;
			allowpopups?: string;
		};
	}
}

export {};
