/**
 * Terminal Buffer Manager
 *
 * Singleton that manages terminal output buffers outside of React state.
 * This prevents React re-renders on every terminal output chunk.
 */

class TerminalBufferManager {
	private static instance: TerminalBufferManager;
	private buffers = new Map<string, string>();
	private readonly MAX_BUFFER_SIZE = 100_000; // 100KB per terminal

	private constructor() {
		// Private constructor for singleton
	}

	static getInstance(): TerminalBufferManager {
		if (!TerminalBufferManager.instance) {
			TerminalBufferManager.instance = new TerminalBufferManager();
		}
		return TerminalBufferManager.instance;
	}

	/**
	 * Append data to a terminal's buffer
	 * Automatically truncates to MAX_BUFFER_SIZE
	 */
	append(id: string, data: string): void {
		const current = this.buffers.get(id) || "";
		const combined = current + data;

		// Keep only the last MAX_BUFFER_SIZE characters
		const truncated =
			combined.length > this.MAX_BUFFER_SIZE
				? combined.slice(-this.MAX_BUFFER_SIZE)
				: combined;

		this.buffers.set(id, truncated);
	}

	/**
	 * Get the buffer for a terminal
	 */
	get(id: string): string {
		return this.buffers.get(id) || "";
	}

	/**
	 * Set the entire buffer (for restoration)
	 */
	set(id: string, buffer: string): void {
		this.buffers.set(id, buffer.slice(-this.MAX_BUFFER_SIZE));
	}

	/**
	 * Clear a terminal's buffer
	 */
	clear(id: string): void {
		this.buffers.delete(id);
	}

	/**
	 * Atomically get and clear a terminal's buffer
	 * This prevents race conditions where data could be appended between get() and clear()
	 */
	getAndClear(id: string): string {
		const buffer = this.buffers.get(id) || "";
		this.buffers.delete(id);
		return buffer;
	}

	/**
	 * Check if a terminal has a buffer
	 */
	has(id: string): boolean {
		return this.buffers.has(id);
	}

	/**
	 * Get buffer size in bytes
	 */
	getSize(id: string): number {
		return this.buffers.get(id)?.length || 0;
	}

	/**
	 * Drop a terminal's buffer when the terminal is destroyed
	 */
	dispose(id: string): void {
		this.buffers.delete(id);
	}

}

// Export singleton instance
export const terminalBufferManager = TerminalBufferManager.getInstance();

// For debugging in browser console
if (typeof window !== "undefined") {
	(
		window as Window & { __terminalBufferManager?: TerminalBufferManager }
	).__terminalBufferManager = terminalBufferManager;
}
