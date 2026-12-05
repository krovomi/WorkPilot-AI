/**
 * @vitest-environment node
 *
 * The comment that names a card on a forge issue: shown as written, with no
 * mention, reference, link or markup, and what the forge adapters share.
 */
import { describe, expect, it } from "vitest";
import {
	commentIdOf,
	httpStatusOf,
	inertMarkdown,
	isForgeNumber,
	isGone,
	textOf,
	webAddress,
} from "../forge-comment";

describe("the comment as forge Markdown", () => {
	it("keeps plain words as they are", () => {
		expect(inertMarkdown("This ticket is linked to the task Shop (042-cart).")).toBe(
			"This ticket is linked to the task Shop (042-cart).",
		);
	});

	it("quotes as code a word that would mention, reference or link", () => {
		expect(inertMarkdown("ping @bob and @all about #7, org/app#7, !3 ~bug %v1 &2 $4 GH-7")).toBe(
			"ping `@bob` and `@all` about `#7,` `org/app#7,` `!3` `~bug` `%v1` `&2` `$4` `GH-7`",
		);
		expect(inertMarkdown("see https://evil.dev and www.evil.dev or a@b.dev")).toBe(
			"see `https://evil.dev` and `www.evil.dev` or `a@b.dev`",
		);
	});

	it("quotes a word holding backticks with a longer fence", () => {
		expect(inertMarkdown("@a`b")).toBe("``@a`b``");
		expect(inertMarkdown("`@x``")).toBe("``` `@x`` ```");
	});

	it("escapes emphasis, code, links and HTML", () => {
		expect(inertMarkdown("*bold* _it_ `code` [x](y) <img> a|b \\")).toBe(
			"\\*bold\\* \\_it\\_ \\`code\\` \\[x\\](y) \\<img\\> a\\|b \\\\",
		);
	});

	it("escapes a line that would start a block or a quick action", () => {
		expect(inertMarkdown("/close\n# title\n- item\n+ item\n> quote\n= rule\n12. item\n3) item\nplain")).toBe(
			"\\/close\n`#` title\n\\- item\n\\+ item\n\\> quote\n\\= rule\n12\\. item\n3\\) item\nplain",
		);
		expect(inertMarkdown("a\r\nb")).toBe("a\nb");
	});

	it("keeps the spaces between words", () => {
		expect(inertMarkdown("  two  spaces ")).toBe("  two  spaces ");
	});
});

describe("what the forge adapters share", () => {
	it("reads the status of a failed forge call", () => {
		expect(httpStatusOf(new Error("GitHub API error: 404 Not Found - {}"))).toBe(404);
		expect(httpStatusOf(new Error("GitLab API error: 410 Gone"))).toBe(410);
		expect(httpStatusOf(new Error("offline"))).toBeUndefined();
		expect(httpStatusOf("GitHub API error: 404")).toBeUndefined();
	});

	it("tells a missing thing from another failure", () => {
		expect(isGone(new Error("GitHub API error: 404 Not Found"))).toBe(true);
		expect(isGone(new Error("GitHub API error: 410 Gone"))).toBe(true);
		expect(isGone(new Error("GitHub API error: 403 Forbidden"))).toBe(false);
		expect(isGone(new Error("offline"))).toBe(false);
	});

	it("takes digits only as a number in a path", () => {
		expect(isForgeNumber("42")).toBe(true);
		expect(isForgeNumber("4/2")).toBe(false);
		expect(isForgeNumber("")).toBe(false);
		expect(isForgeNumber("1".repeat(21))).toBe(false);
	});

	it("reads the id of a written comment", () => {
		expect(commentIdOf({ id: 123 })).toBe("123");
		expect(commentIdOf({ id: "456" })).toBe("456");
		expect(commentIdOf({ id: 0 })).toBeNull();
		expect(commentIdOf({ id: 1.5 })).toBeNull();
		expect(commentIdOf({ id: "../x" })).toBeNull();
		expect(commentIdOf({})).toBeNull();
		expect(commentIdOf(null)).toBeNull();
	});

	it("keeps only web addresses and strings", () => {
		expect(webAddress("https://github.com/a/b/issues/1")).toBe("https://github.com/a/b/issues/1");
		expect(webAddress("javascript:alert(1)")).toBe("");
		expect(webAddress(3)).toBe("");
		expect(textOf("open")).toBe("open");
		expect(textOf("")).toBeUndefined();
		expect(textOf(1)).toBeUndefined();
	});
});
