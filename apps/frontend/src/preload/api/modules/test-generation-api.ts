import { type IpcRendererEvent, ipcRenderer } from "electron";
import type {
	PackageInstallReport,
	TestDestination,
	TestGenerationError,
	TestGenStageEvent,
	TestLibrarySelection,
} from "../../../shared/types/test-generation";
import type { GeneratedReview } from "../../../shared/types/generated-review";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

/**
 * Test Generation API
 *
 * Provides access to test generation functionality from the renderer process.
 */

export type {
	PackageInstallReport,
	TestDestination,
	TestGenerationError,
	TestGenStageEvent,
	TestLibrarySelection,
};

export interface TestGenerationAPI {
	analyzeTestCoverage: (
		filePath: string,
		existingTestPath?: string,
		projectPath?: string,
	) => Promise<{ success: boolean; error?: string }>;
	/**
	 * Where the tests for `filePath` would be written, resolved from the
	 * project's layout before a generation starts. `destination.status ===
	 * "needs_choice"` means the project has no test directory and the user
	 * should be asked; the answer goes back as the `testDir` argument below.
	 */
	resolveTestDestination: (
		filePath: string,
		projectPath?: string,
		existingTestPath?: string,
	) => Promise<{
		success: boolean;
		destination?: TestDestination | null;
		error?: string;
	}>;
	/**
	 * What the tests would be written against: the catalogue, what the project
	 * already references, and the resulting selection. Filesystem only.
	 */
	resolveTestLibraries: (
		filePath?: string,
		projectPath?: string,
		selected?: string[],
		/** Pin the language (TDD, E2E); omitted, the file or the project decides. */
		language?: string,
	) => Promise<{
		success: boolean;
		libraries?: TestLibrarySelection | null;
		error?: string;
	}>;
	/**
	 * Add the chosen-but-absent packages to the project's test project. Never
	 * called by a generation — only from an explicit user action.
	 */
	addTestPackages: (
		selected: string[],
		projectPath: string,
		testDir?: string,
		filePath?: string,
	) => Promise<{
		success: boolean;
		report?: PackageInstallReport | null;
		review?: GeneratedReview | null;
		error?: string;
	}>;
	generateUnitTests: (
		filePath: string,
		existingTestPath?: string,
		coverageTarget?: number,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	) => Promise<{ success: boolean; error?: string }>;
	generateE2ETests: (
		userStory: string,
		targetModule: string,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	) => Promise<{ success: boolean; error?: string }>;
	generateTDDTests: (
		description: string,
		language: string,
		snippetType: string,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	) => Promise<{ success: boolean; error?: string }>;
	cancelTestGeneration: () => Promise<{
		success: boolean;
		cancelled?: boolean;
		error?: string;
	}>;
	onTestGenerationStatus: (callback: (status: string) => void) => void;
	/**
	 * Failures, as a structured payload (message + code + stage + details).
	 * Older main processes send a bare string; consumers normalise with
	 * ``normalizeTestGenerationError`` rather than assuming either shape.
	 */
	onTestGenerationError: (
		callback: (error: TestGenerationError | string) => void,
	) => void;
	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	onTestGenerationResult: (callback: (result: any) => void) => void;
	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	onTestGenerationComplete: (callback: (result: any) => void) => void;
	/** Live pipeline stage events (detect → read → generate → write → done). */
	onTestGenerationProgress: (
		callback: (event: TestGenStageEvent) => void,
	) => void;
	/** Streamed chunks of clean generated test code. */
	onTestGenerationCode: (callback: (delta: string) => void) => void;
	removeTestGenerationStatusListener: (
		callback: (status: string) => void,
	) => void;
	removeTestGenerationErrorListener: (
		callback: (error: TestGenerationError | string) => void,
	) => void;
	removeTestGenerationResultListener: (callback: (result: unknown) => void) => void;
	removeTestGenerationCompleteListener: (
		callback: (result: unknown) => void,
	) => void;
	removeTestGenerationProgressListener: (
		callback: (event: TestGenStageEvent) => void,
	) => void;
	removeTestGenerationCodeListener: (callback: (delta: string) => void) => void;
}

// Type aliases for different callback signatures
type StatusListenerFn = (status: string) => void;
type ErrorListenerFn = (error: TestGenerationError | string) => void;
type ResultListenerFn = (result: unknown) => void;
type CompleteListenerFn = (result: unknown) => void;
type ProgressListenerFn = (event: TestGenStageEvent) => void;
type CodeListenerFn = (delta: string) => void;

// Maps to store callback → actual IPC listener so removeListener can find the exact reference
const statusListeners = new Map<
	StatusListenerFn,
	(event: IpcRendererEvent, status: string) => void
>();
const errorListeners = new Map<
	ErrorListenerFn,
	(event: IpcRendererEvent, error: TestGenerationError | string) => void
>();
const resultListeners = new Map<
	ResultListenerFn,
	(event: IpcRendererEvent, result: unknown) => void
>();
const completeListeners = new Map<
	CompleteListenerFn,
	(event: IpcRendererEvent, result: unknown) => void
>();
const progressListeners = new Map<
	ProgressListenerFn,
	(event: IpcRendererEvent, payload: TestGenStageEvent) => void
>();
const codeListeners = new Map<
	CodeListenerFn,
	(event: IpcRendererEvent, delta: string) => void
>();

export const createTestGenerationAPI = (): TestGenerationAPI => ({
	analyzeTestCoverage: async (
		filePath: string,
		existingTestPath?: string,
		projectPath?: string,
	): Promise<{ success: boolean; error?: string }> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_ANALYZE_COVERAGE, {
			filePath,
			existingTestPath,
			projectPath,
		});
	},

	resolveTestDestination: async (
		filePath: string,
		projectPath?: string,
		existingTestPath?: string,
	): Promise<{
		success: boolean;
		destination?: TestDestination | null;
		error?: string;
	}> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_RESOLVE_DESTINATION, {
			filePath,
			projectPath,
			existingTestPath,
		});
	},

	resolveTestLibraries: async (
		filePath?: string,
		projectPath?: string,
		selected?: string[],
		language?: string,
	): Promise<{
		success: boolean;
		libraries?: TestLibrarySelection | null;
		error?: string;
	}> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_RESOLVE_LIBRARIES, {
			filePath,
			projectPath,
			selected,
			language,
		});
	},

	addTestPackages: async (
		selected: string[],
		projectPath: string,
		testDir?: string,
		filePath?: string,
	): Promise<{
		success: boolean;
		report?: PackageInstallReport | null;
		/** The review card the manifests were edited on (main/generated-review/). */
		review?: GeneratedReview | null;
		error?: string;
	}> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_ADD_PACKAGES, {
			selected,
			projectPath,
			testDir,
			filePath,
		});
	},

	generateUnitTests: async (
		filePath: string,
		existingTestPath?: string,
		coverageTarget?: number,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	): Promise<{ success: boolean; error?: string }> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_GENERATE_UNIT, {
			filePath,
			existingTestPath,
			coverageTarget,
			projectPath,
			testDir,
			testLibraries,
		});
	},

	generateE2ETests: async (
		userStory: string,
		targetModule: string,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	): Promise<{ success: boolean; error?: string }> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_GENERATE_E2E, {
			userStory,
			targetModule,
			projectPath,
			testDir,
			testLibraries,
		});
	},

	generateTDDTests: async (
		description: string,
		language: string,
		snippetType: string,
		projectPath?: string,
		testDir?: string,
		testLibraries?: string[],
	): Promise<{ success: boolean; error?: string }> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_GENERATE_TDD, {
			description,
			language,
			snippetType,
			projectPath,
			testDir,
			testLibraries,
		});
	},

	cancelTestGeneration: async (): Promise<{
		success: boolean;
		cancelled?: boolean;
		error?: string;
	}> => {
		return await ipcRenderer.invoke(IPC_CHANNELS.TEST_GENERATION_CANCEL);
	},

	onTestGenerationStatus: (callback: (status: string) => void) => {
		// Remove any existing listener for this callback before adding a new one
		const existing = statusListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_STATUS, existing);
		}
		const listener = (_event: IpcRendererEvent, status: string) =>
			callback(status);
		statusListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_STATUS, listener);
	},

	onTestGenerationError: (callback: ErrorListenerFn) => {
		const existing = errorListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_ERROR, existing);
		}
		const listener = (
			_event: IpcRendererEvent,
			error: TestGenerationError | string,
		) => callback(error);
		errorListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_ERROR, listener);
	},

	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	onTestGenerationResult: (callback: (result: any) => void) => {
		const existing = resultListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_RESULT, existing);
		}
		// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
		const listener = (_event: IpcRendererEvent, result: any) =>
			callback(result);
		resultListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_RESULT, listener);
	},

	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	onTestGenerationComplete: (callback: (result: any) => void) => {
		const existing = completeListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_COMPLETE, existing);
		}
		// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
		const listener = (_event: IpcRendererEvent, result: any) =>
			callback(result);
		completeListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_COMPLETE, listener);
	},

	onTestGenerationProgress: (callback: (event: TestGenStageEvent) => void) => {
		const existing = progressListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_PROGRESS, existing);
		}
		const listener = (_event: IpcRendererEvent, payload: TestGenStageEvent) =>
			callback(payload);
		progressListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_PROGRESS, listener);
	},

	onTestGenerationCode: (callback: (delta: string) => void) => {
		const existing = codeListeners.get(callback);
		if (existing) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_CODE, existing);
		}
		const listener = (_event: IpcRendererEvent, delta: string) =>
			callback(delta);
		codeListeners.set(callback, listener);
		ipcRenderer.on(IPC_CHANNELS.TEST_GENERATION_CODE, listener);
	},

	removeTestGenerationStatusListener: (callback: (status: string) => void) => {
		const listener = statusListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_STATUS, listener);
			statusListeners.delete(callback);
		}
	},

	removeTestGenerationProgressListener: (
		callback: (event: TestGenStageEvent) => void,
	) => {
		const listener = progressListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_PROGRESS, listener);
			progressListeners.delete(callback);
		}
	},

	removeTestGenerationCodeListener: (callback: (delta: string) => void) => {
		const listener = codeListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_CODE, listener);
			codeListeners.delete(callback);
		}
	},

	removeTestGenerationErrorListener: (callback: ErrorListenerFn) => {
		const listener = errorListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_ERROR, listener);
			errorListeners.delete(callback);
		}
	},

	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	removeTestGenerationResultListener: (callback: (result: any) => void) => {
		const listener = resultListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_RESULT, listener);
			resultListeners.delete(callback);
		}
	},

	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	removeTestGenerationCompleteListener: (callback: (result: any) => void) => {
		const listener = completeListeners.get(callback);
		if (listener) {
			ipcRenderer.removeListener(IPC_CHANNELS.TEST_GENERATION_COMPLETE, listener);
			completeListeners.delete(callback);
		}
	},
});
