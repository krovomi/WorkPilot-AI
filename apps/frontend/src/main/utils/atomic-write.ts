/**
 * Writes a JSON file whole or not at all: to a temporary file beside it, then
 * renamed over it (a rename within one folder is atomic). A process reading
 * the file meanwhile, such as an agent reading its implementation plan while
 * the app records a status change, sees the old content or the new one,
 * never half a file. The temporary file is removed when the write fails.
 *
 * Windows refuses the rename while another process holds the file open (an
 * agent reading it): the rename is tried again a few times, then the file is
 * written in place as before, rather than failing the status change.
 */
import { randomBytes } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";

const BUSY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 5;
const RENAME_PAUSE_MS = 20;

function pause(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isBusy(error: unknown): boolean {
	return BUSY_CODES.has(String((error as NodeJS.ErrnoException).code));
}

export function writeJsonAtomic(filePath: string, value: unknown): void {
	const content = JSON.stringify(value, null, 2);
	const temporary = `${filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		writeFileSync(temporary, content, "utf-8");
		for (let attempt = 1; ; attempt++) {
			try {
				renameSync(temporary, filePath);
				return;
			} catch (error) {
				if (!isBusy(error)) throw error;
				if (attempt === RENAME_ATTEMPTS) break;
				pause(RENAME_PAUSE_MS);
			}
		}
		writeFileSync(filePath, content, "utf-8");
		rmSync(temporary, { force: true });
	} catch (error) {
		rmSync(temporary, { force: true });
		throw error;
	}
}
