/**
 * @vitest-environment node
 *
 * The API smoke proof against a real local HTTP server: only the GET routes
 * that need no input are called, at most fifteen, a dropped connection counts
 * as a failure with its reason, an app without a Swagger page or a report it
 * cannot write still gets its result, and a bad address answers nothing.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warn = vi.hoisted(() => vi.fn());
vi.mock("../app-logger", () => ({ logger: { warn } }));

import { API_SMOKE_REPORT_FILE, runApiSmokeProof, selectSmokeableEndpoints } from "../api-smoke";

let server: Server;
let base: string;
let artifacts: string;
let document: Record<string, unknown>;
let hung: string[];

beforeEach(async () => {
	warn.mockClear();
	artifacts = mkdtempSync(path.join(tmpdir(), "api-smoke-"));
	document = {
		openapi: "3.0.0",
		paths: {
			"/health": { get: {} },
			"/broken": { get: {} },
			"/users/{id}": { get: {} },
		},
	};
	hung = [];
	server = createServer((request, response) => {
		if (request.url === "/swagger/v1/swagger.json" && hung.length === 0) {
			// Never answers: the probe gives up on its own.
			hung.push(request.url);
		} else if (request.url === "/openapi.json") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end(JSON.stringify(document));
		} else if (request.url === "/health") {
			response.writeHead(200);
			response.end("ok");
		} else if (request.url === "/broken") {
			request.socket.destroy();
		} else {
			response.writeHead(404);
			response.end();
		}
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
	rmSync(artifacts, { recursive: true, force: true });
});

describe("the smoke proof", () => {
	beforeEach(() => {
		hung.push("answer every probe");
	});

	it("gives up on a probe that never answers, and goes on to the next", async () => {
		hung.length = 0;
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const running = runApiSmokeProof(base, artifacts);
			await vi.waitFor(() => expect(hung).toHaveLength(1), { timeout: 2000 });
			await vi.advanceTimersByTimeAsync(5000);
			vi.useRealTimers();
			expect((await running)?.specUrl).toBe(`${base}/openapi.json`);
		} finally {
			vi.useRealTimers();
		}
	});

	it("calls the routes, counts a dropped connection as a failure, and writes its report", async () => {
		const smoke = await runApiSmokeProof(base, artifacts);
		expect(smoke).toMatchObject({
			specUrl: `${base}/openapi.json`,
			swaggerUiUrl: undefined,
			attempted: 2,
			passed: 1,
			failed: 1,
		});
		const broken = smoke?.results.find((r) => r.path === "/broken");
		expect(broken).toMatchObject({ ok: false, method: "GET" });
		expect(broken?.status).toBeUndefined();
		expect(broken?.error).toBeTruthy();
		const report = readFileSync(path.join(artifacts, API_SMOKE_REPORT_FILE), "utf-8");
		expect(report).toContain("Result: **1/2 endpoints passed**");
		expect(report).not.toContain("Swagger UI:");
		expect(report).toMatch(/\| `GET \/broken` \| — \| \d+ ms \| ❌ .+ \|/);
	});

	it("keeps its result when the report cannot be written", async () => {
		const smoke = await runApiSmokeProof(base, path.join(artifacts, "missing", "deeper"));
		expect(smoke?.attempted).toBe(2);
		expect(warn).toHaveBeenCalledWith("[ApiSmoke] Could not write report:", expect.any(Error));
	});

	it("answers nothing for an address that is not one", async () => {
		expect(await runApiSmokeProof("not a url", artifacts)).toBeNull();
		expect(warn).toHaveBeenCalledWith("[ApiSmoke] Smoke proof failed:", expect.any(Error));
	});
});

describe("the routes called", () => {
	it("are GET routes needing no input, not deprecated, fifteen at most", () => {
		const paths: Record<string, unknown> = {
			"/upper": { GET: {} },
			"/old": { get: { deprecated: true } },
			"/search": { get: { parameters: [{ name: "q", required: true }] } },
			"/optional": { get: { parameters: [null, { name: "page", required: false }] } },
			"/post-only": { post: {} },
			"/odd": { get: "not an operation" },
			"/nothing": null,
		};
		for (let i = 0; i < 20; i++) paths[`/r${i}`] = { get: {} };
		const endpoints = selectSmokeableEndpoints({ swagger: "2.0", basePath: "/api", paths: paths as never });
		expect(endpoints).toHaveLength(15);
		expect(endpoints.slice(0, 3)).toEqual([
			{ method: "GET", path: "/api/upper" },
			{ method: "GET", path: "/api/optional" },
			{ method: "GET", path: "/api/r0" },
		]);
		expect(selectSmokeableEndpoints({ openapi: "3.1.0" })).toEqual([]);
	});
});
