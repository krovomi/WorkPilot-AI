/**
 * The API profile form's helpers: a key is shown by its last four characters
 * only, an endpoint must be an http(s) URL, and a key must look like one.
 */
import { describe, expect, it } from "vitest";
import { sanitizeMarkdownForDisplay } from "../utils";
import { isValidApiKey, isValidUrl, maskApiKey } from "../profile-utils";

describe("profile helpers", () => {
	it("masks a key down to its last four characters, and a short key entirely", () => {
		expect(maskApiKey("sk-ant-test-key-1234")).toBe("••••1234");
		expect(maskApiKey("1234")).toBe("••••");
		expect(maskApiKey("")).toBe("••••");
	});

	it("accepts only an http or https endpoint", () => {
		expect(isValidUrl("https://api.example.com/v1")).toBe(true);
		expect(isValidUrl("http://localhost:11434")).toBe(true);
		expect(isValidUrl("ftp://files.example.com")).toBe(false);
		expect(isValidUrl("not a url")).toBe(false);
		expect(isValidUrl("   ")).toBe(false);
	});

	it("accepts a key of twelve or more key characters", () => {
		expect(isValidApiKey(" sk-ant_abc.def+123 ")).toBe(true);
		expect(isValidApiKey("short-key")).toBe(false);
		expect(isValidApiKey("has spaces inside it")).toBe(false);
		expect(isValidApiKey("  ")).toBe(false);
	});
});

describe("sanitizeMarkdownForDisplay", () => {
	it("shows nothing for an empty text", () => {
		expect(sanitizeMarkdownForDisplay("")).toBe("");
	});
});
