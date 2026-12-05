import { ipcRenderer } from "electron";
import type { PlaygroundResult } from "../../../main/code-playground-service";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { createIpcListener } from "./ipc-utils";

export interface CodePlaygroundAPI {
	/**
	 * Start code playground generation
	 */
	startCodePlayground: (
		projectId: string,
		idea: string,
		playgroundType: string,
		sandboxType: string,
	) => void;

	/**
	 * Listen for streaming output chunks
	 */
	onCodePlaygroundStreamChunk: (
		callback: (chunk: string) => void,
	) => () => void;

	/**
	 * Listen for status updates
	 */
	onCodePlaygroundStatus: (callback: (status: string) => void) => () => void;

	/**
	 * Listen for errors
	 */
	onCodePlaygroundError: (callback: (error: string) => void) => () => void;

	/**
	 * Listen for completion with result
	 */
	onCodePlaygroundComplete: (
		callback: (result: PlaygroundResult) => void,
	) => () => void;

}

export function createCodePlaygroundAPI(): CodePlaygroundAPI {
	return {
		startCodePlayground: (
			projectId: string,
			idea: string,
			playgroundType: string,
			sandboxType: string,
		) => {
			ipcRenderer.send(IPC_CHANNELS.CODE_PLAYGROUND_START, {
				projectId,
				idea,
				playgroundType,
				sandboxType,
			});
		},

		// `ipcRenderer.on` hands back `ipcRenderer` itself: calling
		// `removeAllListeners()` on it dropped every listener of the window
		// (task progress, terminals…), not just this one.
		onCodePlaygroundStreamChunk: (callback: (chunk: string) => void) =>
			createIpcListener(IPC_CHANNELS.CODE_PLAYGROUND_STREAM_CHUNK, callback),

		onCodePlaygroundStatus: (callback: (status: string) => void) =>
			createIpcListener(IPC_CHANNELS.CODE_PLAYGROUND_STATUS, callback),

		onCodePlaygroundError: (callback: (error: string) => void) =>
			createIpcListener(IPC_CHANNELS.CODE_PLAYGROUND_ERROR, callback),

		onCodePlaygroundComplete: (callback: (result: PlaygroundResult) => void) =>
			createIpcListener(IPC_CHANNELS.CODE_PLAYGROUND_COMPLETE, callback),
	};
}
