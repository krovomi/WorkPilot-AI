import { describe, expect, it } from "vitest";
import { STREAM_ORIGINS_ENV, streamAllowedOrigins } from "../stream-origins";

describe("streamAllowedOrigins", () => {
	it("admits the packaged renderer only", () => {
		expect(streamAllowedOrigins({}, undefined)).toBe("file://");
	});

	it("admits the dev server's page in development", () => {
		expect(streamAllowedOrigins({}, "http://localhost:5173/")).toBe(
			"file://,http://localhost:5173",
		);
	});

	it("admits no page for a dev URL that is not http(s) or not a URL", () => {
		expect(streamAllowedOrigins({}, "javascript:alert(1)")).toBe("file://");
		expect(streamAllowedOrigins({}, "not a url")).toBe("file://");
	});

	it("keeps the list a person set", () => {
		const env = { [STREAM_ORIGINS_ENV]: "http://devbox.lan:5173" };
		expect(streamAllowedOrigins(env, "http://localhost:5173")).toBe(
			"http://devbox.lan:5173",
		);
		expect(streamAllowedOrigins({ [STREAM_ORIGINS_ENV]: "  " }, undefined)).toBe(
			"file://",
		);
	});
});
