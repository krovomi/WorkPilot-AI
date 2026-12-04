/**
 * The emulator's landing guess on its edges: route declarations it cannot turn
 * into a static address, the framework docs page, ties, and the address bar
 * given addresses or a server URL that do not parse.
 */
import { describe, expect, it } from "vitest";
import {
	buildLandingUrl,
	deriveLandingCandidates,
	resolveAddressInput,
	routeFromFilePath,
	sameAddress,
} from "../emulator-landing";

function patch(...lines: string[]): string {
	return ["@@ -0,0 +1 @@", ...lines.map((line) => `+${line}`)].join("\n");
}
const routes = (file: string, ...lines: string[]) =>
	deriveLandingCandidates([{ path: file, patch: patch(...lines) }]).map((c) => c.path);

describe("route declarations", () => {
	it("keep the static part of a route, up to what an address cannot carry", () => {
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("api/[action]")]')).toEqual(["/api"]);
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("api/items{id}")]')).toEqual(["/api"]);
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("api/id:int")]')).toEqual(["/api"]);
	});

	it("give nothing for an empty, absolute or wholly dynamic route", () => {
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("")]')).toEqual([]);
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("https://other.example/api")]')).toEqual([]);
		expect(routes("src/Api/Controllers/ItemsController.cs", '[Route("{id}")]')).toEqual([]);
	});

	it("give nothing for [controller] when the file declares no controller class", () => {
		expect(routes("src/Api/Routes.cs", '[Route("[controller]/list")]')).toEqual([]);
	});

	it("put the shorter route first, then by name", () => {
		expect(routes("src/Api/Program.cs", 'app.MapGet("/b/x", h);', 'app.MapGet("/b", h);', 'app.MapGet("/a", h);')).toEqual([
			"/a",
			"/b",
			"/b/x",
		]);
	});
});

describe("other sources", () => {
	it("skip a file without a path and fall back on NestJS's docs page", () => {
		expect(deriveLandingCandidates([{ path: "" }], { framework: "NestJS" })).toEqual([{ path: "/api", source: "api-docs" }]);
		expect(deriveLandingCandidates([], { framework: "express" })).toEqual([]);
	});

	it("read a page path with an empty segment", () => {
		expect(routeFromFilePath("app//reports/page.tsx")).toBe("/reports");
	});
});

describe("address bar", () => {
	it("keeps the server URL when it does not parse", () => {
		expect(buildLandingUrl("not a url", "/swagger")).toBe("not a url");
	});

	it("refuses an http address or a relative path that does not parse", () => {
		expect(resolveAddressInput("http://[::1", "http://localhost:5000")).toBeNull();
		expect(resolveAddressInput("/swagger", "not a url")).toBeNull();
	});

	it("compares two unparsable addresses as written", () => {
		expect(sameAddress("not a url", "not a url")).toBe(true);
		expect(sameAddress("not a url", "other")).toBe(false);
	});
});
