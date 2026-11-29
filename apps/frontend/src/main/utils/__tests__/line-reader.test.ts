import { describe, expect, it } from "vitest";
import { lineReader } from "../line-reader";

describe("lineReader", () => {
	it("passes on whole lines however the chunks were cut", () => {
		const lines: string[] = [];
		const reader = lineReader((line) => lines.push(line));
		reader.push("first\nsec");
		reader.push("ond");
		reader.push("\n\nthird");
		expect(lines).toEqual(["first", "second", ""]);
		reader.end();
		expect(lines).toEqual(["first", "second", "", "third"]);
		reader.end();
		expect(lines).toHaveLength(4);
	});

	it("passes nothing at the end when the stream ended on a newline", () => {
		const lines: string[] = [];
		const reader = lineReader((line) => lines.push(line));
		reader.push("only\n");
		reader.end();
		expect(lines).toEqual(["only"]);
	});
});
