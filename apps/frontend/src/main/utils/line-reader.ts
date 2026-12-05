/**
 * Whole lines out of a stream read in arbitrary chunks.
 *
 * A pipe read ends wherever the OS cut it, often in the middle of a line. A
 * runner's result is one line of JSON that can run to hundreds of kilobytes
 * (a generated pipeline, a playground's files, a delta record): parsed chunk
 * by chunk, it was cut in two, failed to parse, and a successful run was
 * reported as a failure. The tail of each chunk waits here for the rest of
 * its line.
 */
export interface LineReader {
	/** Feed a chunk; every line it completes is passed on. */
	push(chunk: string): void;
	/** The stream ended: pass on the last line if it had no newline. */
	end(): void;
}

export function lineReader(onLine: (line: string) => void): LineReader {
	let pending = "";
	return {
		push(chunk) {
			const lines = (pending + chunk).split("\n");
			// split() always returns at least one item: the unfinished tail.
			pending = String(lines.pop());
			for (const line of lines) onLine(line);
		},
		end() {
			const last = pending;
			pending = "";
			if (last) onLine(last);
		},
	};
}
