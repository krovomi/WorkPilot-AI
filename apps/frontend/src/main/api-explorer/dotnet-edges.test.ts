/**
 * The ASP.NET Core declarations the main scan meets less often: catch-all and
 * rooted templates, hidden actions, injected and unreadable parameters,
 * comments between an attribute and its method, members that are not methods,
 * and minimal API calls that name no route literal.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectDotnet } from "./dotnet";
import type { DetectedRoute } from "./types";

const projects: string[] = [];

afterEach(() => {
	for (const project of projects.splice(0)) {
		rmSync(project, { recursive: true, force: true });
	}
});

function scan(files: Record<string, string>) {
	const project = mkdtempSync(path.join(tmpdir(), "workpilot-dotnet-edges-"));
	projects.push(project);
	for (const [relative, content] of Object.entries(files)) {
		const target = path.join(project, relative);
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, content);
	}
	return detectDotnet(project);
}

function route(routes: DetectedRoute[], method: string, routePath: string): DetectedRoute | undefined {
	return routes.find((candidate) => candidate.path === routePath && candidate.methods.includes(method));
}

const STORE = `using Microsoft.AspNetCore.Mvc;

namespace Shop;

public interface IPaymentGateway { }

public class Basket
{
    public int Count { get; set; }
}

[ApiController]
[Route("shop")]
[Tags("Store")]
public class StoreController : ControllerBase
{
    [HttpGet("files/{**path}")]
    public IActionResult Files(string path) => Ok();

    [HttpGet("~/health")]
    public IActionResult Health(ILogger<StoreController> logger, IPaymentGateway gateway, [FromServices] Basket injected, int) => Ok();

    [HttpGet("/rooted")]
    public IActionResult Rooted(Basket[] baskets) => Ok();

    [HttpGet("/absolute")]
    [ApiExplorerSettings(IgnoreApi = true)]
    public IActionResult Hidden() => Ok();

    [HttpPost("basket")]
    [ProducesResponseType(typeof(Basket))]
    public IActionResult Add(Basket basket) => Ok();

    [HttpPut("basket")]
    [ProducesResponseType()]
    public IActionResult Replace(Basket? basket) => Ok();

    [HttpGet("search")]
    [Produces<Basket>]
    [Produces("application/json")]
    public IActionResult Search(Unknown filter) => Ok();

    [Route("member/{id}")]
    [HttpGet]
    [Tags("Members")]
    public IActionResult Member(int id) => Ok();

    [HttpGet("commented")]
    // a comment between the attribute and the method
    public IActionResult Commented() => Ok();

    [HttpPut] public int Field;

    [HttpGet("plus")] public static Basket operator +(Basket a, Basket b) => a;

    [HttpDelete] public int Last => 1;
}
`;

describe("detectDotnet — controller edges", () => {
	const { routes, schemas } = scan({
		"Controllers/StoreController.cs": STORE,
		// A class whose body never closes, its last attribute followed by a comment only.
		"Controllers/TailController.cs": "public class TailController\n{\n    [HttpGet] // never closed",
		// A controller's name with no body after it.
		"Notes.cs": "// see class DanglingController",
	});

	it("keeps a catch-all parameter, and roots a template that starts with ~/ or /", () => {
		expect(route(routes, "GET", "/shop/files/{path}")?.parameters).toEqual([
			{ name: "path", in: "path", required: true, schema: { type: "string" } },
		]);
		expect(route(routes, "GET", "/health")).toBeDefined();
		expect(route(routes, "GET", "/rooted")).toBeDefined();
	});

	it("leaves out a hidden action, the members that are no methods, and a body that never closes", () => {
		expect(route(routes, "GET", "/absolute")).toBeUndefined();
		expect(route(routes, "PUT", "/shop")).toBeUndefined();
		expect(route(routes, "GET", "/shop/plus")).toBeUndefined();
		expect(route(routes, "DELETE", "/shop")).toBeUndefined();
		expect(routes.some((candidate) => /Tail|Dangling/.test(candidate.path))).toBe(false);
	});

	it("sends no logger, service, injected value or untyped parameter", () => {
		expect(route(routes, "GET", "/health")?.parameters).toEqual([]);
		expect(route(routes, "GET", "/health")?.requestBody).toBeUndefined();
	});

	it("reads a complex parameter of a body verb as its body, optional when nullable", () => {
		expect(route(routes, "POST", "/shop/basket")?.requestBody).toEqual({
			required: true,
			contentType: "application/json",
			schema: { $ref: "#/components/schemas/Basket" },
		});
		expect(route(routes, "PUT", "/shop/basket")?.requestBody?.required).toBe(false);
		expect(schemas.Basket).toBeDefined();
	});

	it("answers 200 for a response type without a status, and for [Produces<T>]", () => {
		expect(route(routes, "POST", "/shop/basket")?.responses).toEqual({
			"200": { description: "Success", schema: { $ref: "#/components/schemas/Basket" } },
		});
		expect(route(routes, "PUT", "/shop/basket")?.responses).toEqual({ "200": { description: "Success" } });
		expect(route(routes, "GET", "/shop/search")?.responses).toEqual({
			"200": { description: "Success", schema: { $ref: "#/components/schemas/Basket" } },
		});
	});

	it("spreads no query parameter out of a type it does not know, or out of an array of DTOs", () => {
		expect(route(routes, "GET", "/shop/search")?.parameters).toEqual([]);
		expect(route(routes, "GET", "/rooted")?.parameters).toEqual([]);
	});

	it("takes the route and the tag a member declares over the class's", () => {
		const member = route(routes, "GET", "/shop/member/{id}");
		expect(member?.tag).toBe("Members");
		expect(route(routes, "GET", "/shop/files/{path}")?.tag).toBe("Store");
	});

	it("reaches the method past a comment under its attribute", () => {
		expect(route(routes, "GET", "/shop/commented")?.file).toBe(path.join("Controllers", "StoreController.cs"));
	});
});

describe("detectDotnet — minimal API edges", () => {
	const { routes } = scan({
		"Program.cs": `var app = WebApplication.Create(args);
app.MapGet();
const string Path = "/r";
app.MapGet(Path, () => 1);
app.MapMethods("/none", new string[0], () => 1);
app.MapGet("/delegate", (Delegate)Handler);
app.MapGet("/bare/{id}", id => id);
`,
	});

	it("skips a call without a route literal, or without a verb", () => {
		expect(routes.map((candidate) => `${candidate.methods.join(",")} ${candidate.path}`).sort()).toEqual([
			"GET /bare/{id}",
			"GET /delegate",
		]);
	});

	it("reads no parameter out of a cast delegate, and none untyped out of a bare lambda", () => {
		expect(route(routes, "GET", "/delegate")?.parameters).toEqual([]);
		expect(route(routes, "GET", "/bare/{id}")?.parameters).toEqual([
			{ name: "id", in: "path", required: true, schema: { type: "string" } },
		]);
	});
});
