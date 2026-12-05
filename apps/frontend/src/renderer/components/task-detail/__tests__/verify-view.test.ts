/** What the verification card reads from a record, including a record missing parts. */

import { describe, expect, it } from "vitest";
import type { VerifyRecord } from "../../../lib/agent-tools-api";
import { endpointSummary, remainingErrors, statusVariant } from "../verify-view";

function record(parts: Partial<VerifyRecord>): VerifyRecord {
	return { targets: [], mobile: [], endpoints: [], ...parts } as unknown as VerifyRecord;
}

describe("verify-view", () => {
	it("reads a missing or unknown status as unknown", () => {
		expect(statusVariant(undefined)).toBe("outline");
		expect(statusVariant("exploded")).toBe("outline");
		expect(statusVariant("fail")).toBe("destructive");
	});

	it("counts the errors of targets and devices, a missing list as none", () => {
		const r = record({
			targets: [{ errors: [{}, {}] }, {}] as unknown as VerifyRecord["targets"],
			mobile: [{ errors: [{}] }, {}] as unknown as VerifyRecord["mobile"],
		});
		expect(remainingErrors(r)).toBe(3);
	});

	it("counts an endpoint without an outcome as called", () => {
		const r = record({
			endpoints: [
				{ ok: true },
				{ ok: false, outcome: "called" },
				{ ok: false, outcome: "auth" },
			] as unknown as VerifyRecord["endpoints"],
		});
		expect(endpointSummary(r)).toEqual({ ok: 1, called: 2, auth: 1 });
	});
});
