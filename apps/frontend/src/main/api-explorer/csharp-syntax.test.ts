/**
 * The C# scanning primitives on the source that breaks a regex: raw and
 * verbatim strings, escapes, comments, unterminated or unbalanced text,
 * Rust lifetimes, and braces inside a statement.
 */
import { describe, expect, it } from "vitest";
import {
	attributeName,
	findMatching,
	findStatementEnd,
	skipStringLiteral,
	splitTopLevel,
	stringLiterals,
	unquote,
} from "./csharp-syntax";

describe("skipStringLiteral", () => {
	it("ends a raw string on its closing triple quote, or at the end of the file", () => {
		const raw = 'x = """a "quoted" {brace}""";';
		expect(skipStringLiteral(raw, 4)).toBe(raw.indexOf('""";') + 2);
		expect(skipStringLiteral('"""never closed', 0)).toBe(15);
	});

	it("reads doubled quotes in a verbatim string, whatever its prefixes", () => {
		for (const prefix of ["@", "$@", "@$"]) {
			const source = `${prefix}"C:\\dir ""x"" end" + 1`;
			const start = prefix.length;
			expect(source[skipStringLiteral(source, start)]).toBe('"');
			expect(source.slice(start, skipStringLiteral(source, start) + 1)).toBe('"C:\\dir ""x"" end"');
		}
		const multiline = '@"multi\nline';
		expect(skipStringLiteral(multiline, 1)).toBe(multiline.length);
	});

	it("skips escapes, and stops a regular string, not a template, at the end of its line", () => {
		const escaped = '"a \\" b" rest';
		expect(skipStringLiteral(escaped, 0)).toBe(7);
		expect(skipStringLiteral('"broken\nnext', 0)).toBe(7);
		expect(skipStringLiteral("`a\nb` rest", 0)).toBe(4);
		expect(skipStringLiteral('"open', 0)).toBe(5);
	});
});

describe("findMatching", () => {
	it("skips comments, and answers the end of the source when a comment or the text never closes", () => {
		const source = "{ /* } */ // }\n }";
		expect(findMatching(source, 0, "{", "}")).toBe(source.length - 1);
		expect(findMatching("{ // }", 0, "{", "}")).toBe(6);
		expect(findMatching("{ /* }", 0, "{", "}")).toBe(6);
		expect(findMatching("{ {", 0, "{", "}")).toBe(3);
	});

	it("reads a Rust lifetime as a lifetime, not an unterminated char", () => {
		const source = "fn a(x: &'static str) { let c = '}'; }";
		expect(findMatching(source, source.indexOf("{"), "{", "}", { lifetimes: true })).toBe(source.length - 1);
	});
});

describe("findStatementEnd", () => {
	it("ends a statement on the first top-level semicolon, past comments, strings and blocks", () => {
		const source = 'var x = new { A = 1; } /* ; */ // ;\n + "a;b" + f(1;2);';
		expect(findStatementEnd(source, 0)).toBe(source.length - 1);
	});

	it("answers the end of the source without a semicolon, or after a comment that never closes", () => {
		expect(findStatementEnd("var x = 1 // ;", 0)).toBe(14);
		expect(findStatementEnd("var x = /* ;", 0)).toBe(12);
		expect(findStatementEnd("var x = 1", 0)).toBe(9);
	});

	it("reads a Rust lifetime as a lifetime", () => {
		const source = "let s: &'a str = x;";
		expect(findStatementEnd(source, 0, { lifetimes: true })).toBe(source.length - 1);
	});
});

describe("text helpers", () => {
	it("splits on top-level separators only", () => {
		expect(splitTopLevel('Dictionary<string, int> a, string b = ",", (int, int) c')).toEqual([
			"Dictionary<string, int> a",
			'string b = ","',
			"(int, int) c",
		]);
	});

	it("unquotes literals, verbatim ones included, and leaves other text as it is", () => {
		expect(unquote('@"a ""b"""')).toBe('a "b"');
		expect(unquote("nameof(User)")).toBe("nameof(User)");
		expect(stringLiterals('Route("api/[controller]") + @"x"')).toEqual(["api/[controller]", "x"]);
	});

	it("names an attribute without its target, namespace or suffix", () => {
		expect(attributeName('property: JsonPropertyName("cur")')).toBe("JsonPropertyName");
		expect(attributeName("global::System.ComponentModel.DataAnnotations.RequiredAttribute")).toBe("Required");
		expect(attributeName("return: NotNull")).toBe("NotNull");
	});
});
