/**
 * A frame the renderer fills with content it did not write (generated HTML,
 * an HTTP response, an MCP App view) runs in its own opaque origin. A sandbox
 * that grants `allow-scripts` together with `allow-same-origin` gives that
 * content the renderer's origin back, and with it the parent window. This test
 * refuses the pair in any sandbox attribute or property of the renderer.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const RENDERER = path.resolve(__dirname, "..");
// `sandbox="…"`, `sandbox={"…"}`, `sandbox={`…`}` and `.sandbox = "…"`.
const SANDBOX = /\bsandbox\s*=\s*\{?\s*["'`]([^"'`]*)["'`]/g;

function sourceFiles(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			return entry.name === "__tests__" || entry.name === "__mocks__" ? [] : sourceFiles(full);
		}
		if (!/\.(ts|tsx)$/.test(entry.name) || /\.(test|spec|stories)\.tsx?$|\.d\.ts$/.test(entry.name)) {
			return [];
		}
		return [full];
	});
}

function sandboxesGrantingTheParentOrigin(source: string): string[] {
	return [...source.matchAll(SANDBOX)]
		.map((match) => match[1])
		.filter((value) => {
			const tokens = value.split(/\s+/);
			return tokens.includes("allow-scripts") && tokens.includes("allow-same-origin");
		});
}

describe("iframe sandboxes in the renderer", () => {
	it("recognises the forbidden pair in every spelling", () => {
		expect(sandboxesGrantingTheParentOrigin('<iframe sandbox="allow-scripts allow-same-origin" />')).toHaveLength(1);
		expect(sandboxesGrantingTheParentOrigin("<iframe sandbox={'allow-same-origin  allow-scripts'} />")).toHaveLength(1);
		expect(sandboxesGrantingTheParentOrigin('frame.sandbox = "allow-scripts allow-same-origin allow-forms";')).toHaveLength(1);
		expect(sandboxesGrantingTheParentOrigin('<iframe sandbox="allow-scripts" />')).toEqual([]);
		expect(sandboxesGrantingTheParentOrigin('<iframe sandbox="" />')).toEqual([]);
	});

	it("never grants scripts and the parent origin together", () => {
		const offenders = sourceFiles(RENDERER).flatMap((file) =>
			sandboxesGrantingTheParentOrigin(readFileSync(file, "utf-8")).map(
				(value) => `${path.relative(RENDERER, file)}: sandbox="${value}"`,
			),
		);
		expect(offenders).toEqual([]);
	});
});
