// @vitest-environment node
/**
 * The Hugging Face model search, against a stand-in for the MCP SDK: the
 * tool it picks, the arguments it sends, what it answers on a refusal or a
 * broken connection, and the result shapes the parser still reads.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({
	tools: [] as Array<{ name: string }> | null,
	result: null as unknown,
	connectError: null as unknown,
	transportError: null as Error | null,
	closeError: null as Error | null,
	calls: [] as Array<{ name: string; arguments: Record<string, unknown> }>,
	transports: [] as Array<{ url: string; options: unknown }>,
	closed: 0,
}));

vi.mock("../../app-logger", () => ({
	appLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => ({
	StreamableHTTPClientTransport: class {
		constructor(url: URL, options: unknown) {
			if (sdk.transportError) throw sdk.transportError;
			sdk.transports.push({ url: url.toString(), options });
		}
	},
}));

vi.mock("@modelcontextprotocol/sdk/client/index.js", () => ({
	Client: class {
		async connect(): Promise<void> {
			if (sdk.connectError !== null) throw sdk.connectError;
		}
		async listTools(): Promise<{ tools: Array<{ name: string }> } | null> {
			return sdk.tools === null ? null : { tools: sdk.tools };
		}
		async callTool(call: { name: string; arguments: Record<string, unknown> }): Promise<unknown> {
			sdk.calls.push(call);
			return sdk.result;
		}
		async close(): Promise<void> {
			sdk.closed++;
			if (sdk.closeError) throw sdk.closeError;
		}
	},
}));

import { parseModelSearchResult, searchHuggingFaceModels } from "../hf-mcp-client";

function textResult(text: string): unknown {
	return { content: [{ type: "text", text }] };
}

beforeEach(() => {
	sdk.tools = [{ name: "hub_repo_search" }];
	sdk.result = textResult(JSON.stringify([{ id: "a/one" }, { id: "b/two" }, { id: "c/three" }]));
	sdk.connectError = null;
	sdk.transportError = null;
	sdk.closeError = null;
	sdk.calls = [];
	sdk.transports = [];
	sdk.closed = 0;
});

describe("searchHuggingFaceModels", () => {
	it("asks hub_repo_search with every filter as a hub tag and the token as a bearer", async () => {
		const result = await searchHuggingFaceModels({
			query: "qwen",
			task: "text-generation",
			library: "gguf",
			language: "fr",
			license: "apache-2.0",
			author: "Qwen",
			sort: "trending",
			limit: 2,
			token: "hf-test-0000",
		});

		expect(result).toEqual({
			success: true,
			data: [
				{ id: "a/one", downloads: undefined, likes: undefined, pipelineTag: undefined, url: "https://huggingface.co/a/one" },
				{ id: "b/two", downloads: undefined, likes: undefined, pipelineTag: undefined, url: "https://huggingface.co/b/two" },
			],
		});
		expect(sdk.transports).toEqual([
			{
				url: "https://huggingface.co/mcp",
				options: { requestInit: { headers: { Authorization: "Bearer hf-test-0000" } } },
			},
		]);
		expect(sdk.calls).toEqual([
			{
				name: "hub_repo_search",
				arguments: {
					repo_types: ["model"],
					limit: 2,
					query: "qwen",
					filters: ["text-generation", "gguf", "fr", "license:apache-2.0"],
					author: "Qwen",
					sort: "trendingScore",
				},
			},
		]);
		expect(sdk.closed).toBe(1);
	});

	it.each([
		["downloads", "downloads"],
		["likes", "likes"],
		["created", "createdAt"],
		["modified", "lastModified"],
	] as const)("maps the %s sort to %s", async (sort, expected) => {
		await searchHuggingFaceModels({ sort });
		expect(sdk.calls[0].arguments.sort).toBe(expected);
	});

	it("sends no query, no filter and no sort when nothing narrows the search", async () => {
		await searchHuggingFaceModels({ task: "" });
		expect(sdk.transports[0].options).toEqual({ requestInit: undefined });
		expect(sdk.calls[0].arguments).toEqual({ repo_types: ["model"], limit: 30 });
	});

	it("searches with the defaults when called without parameters", async () => {
		await searchHuggingFaceModels();
		expect(sdk.calls[0].arguments).toEqual({ repo_types: ["model"], limit: 30, filters: ["text-generation"] });
	});

	it("gives an older model_search tool its discrete fields", async () => {
		sdk.tools = [{ name: "list_spaces" }, { name: "model_search" }];
		await searchHuggingFaceModels({ query: "llama", task: "text-generation", sort: "likes", limit: 5 });
		expect(sdk.calls).toEqual([
			{ name: "model_search", arguments: { limit: 5, query: "llama", task: "text-generation", sort: "likes" } },
		]);
	});

	it("leaves out of an older tool's arguments what the person did not give", async () => {
		sdk.tools = [{ name: "search_models" }];
		await searchHuggingFaceModels({ task: "" });
		expect(sdk.calls[0].arguments).toEqual({ limit: 30 });
	});

	it("falls back to a tool whose name reads as a model or repository search", async () => {
		sdk.tools = [{ name: "space_search" }, { name: "repo_lookup_search" }];
		await searchHuggingFaceModels({ query: "x" });
		expect(sdk.calls[0].name).toBe("repo_lookup_search");
	});

	it("answers an error when the server offers no model search", async () => {
		sdk.tools = [{ name: "space_search" }];
		expect(await searchHuggingFaceModels()).toEqual({
			success: false,
			error: "Hugging Face MCP exposes no model-search tool.",
		});
		expect(sdk.calls).toEqual([]);
		expect(sdk.closed).toBe(1);
	});

	it("reads a missing tool list as no tool", async () => {
		sdk.tools = null;
		expect((await searchHuggingFaceModels()).success).toBe(false);
	});

	it("answers an error when the tool reports one", async () => {
		sdk.result = { isError: true, content: [] };
		expect(await searchHuggingFaceModels()).toEqual({
			success: false,
			error: "Hugging Face MCP returned an error.",
		});
	});

	it("reads an empty answer as no model", async () => {
		sdk.result = undefined;
		expect(await searchHuggingFaceModels()).toEqual({ success: true, data: [] });
	});

	it("names the failure when the server cannot be reached, and still closes", async () => {
		sdk.connectError = new Error("fetch failed");
		sdk.closeError = new Error("not connected");
		expect(await searchHuggingFaceModels()).toEqual({
			success: false,
			error: "Hugging Face MCP unreachable: fetch failed",
		});
		expect(sdk.closed).toBe(1);
	});

	it("names a failure thrown as a plain value", async () => {
		sdk.connectError = "socket hang up";
		expect(await searchHuggingFaceModels()).toEqual({
			success: false,
			error: "Hugging Face MCP unreachable: socket hang up",
		});
	});

	it("has nothing to close when the transport cannot be built", async () => {
		sdk.transportError = new Error("bad url");
		expect(await searchHuggingFaceModels()).toEqual({
			success: false,
			error: "Hugging Face MCP unreachable: bad url",
		});
		expect(sdk.closed).toBe(0);
	});
});

describe("parseModelSearchResult, the remaining shapes", () => {
	it("parses a JSON string handed over as is", () => {
		expect(parseModelSearchResult('{"results": [{"model_id": "x/y", "task": "fill-mask", "url": "https://example.test/x"}]}')).toEqual([
			{ id: "x/y", downloads: undefined, likes: undefined, pipelineTag: "fill-mask", url: "https://example.test/x" },
		]);
	});

	it("scans a plain string that is not JSON for ids", () => {
		expect(parseModelSearchResult("try org/model next").map((m) => m.id)).toEqual(["org/model"]);
	});

	it("drops an entry without an id and one that is neither text nor object", () => {
		expect(parseModelSearchResult({ data: [{ likes: 3 }, 42, null, { repo_id: "r/s", downloadsAllTime: 7 }] })).toEqual([
			{ id: "r/s", downloads: 7, likes: undefined, pipelineTag: undefined, url: "https://huggingface.co/r/s" },
		]);
	});

	it("reads the text of the blocks that carry text only", () => {
		const models = parseModelSearchResult({
			content: [{ type: "image" }, { type: "text" }, { text: '{"items": ["p/q"]}' }],
		});
		expect(models.map((m) => m.id)).toEqual(["p/q"]);
	});

	it("reads counts in billions, leaves unreadable ones out and skips headings that are not a repository", () => {
		const md = [
			"### Models",
			"### big/model",
			"**Downloads:** 1.5B | **Likes:** n/a",
			"### odd/model",
			"**Downloads:** 1.2.3 | **Task:** text-generation",
			"### big/model",
			"**Downloads:** 9",
		].join("\n");
		expect(parseModelSearchResult(md)).toEqual([
			{ id: "big/model", downloads: 1_500_000_000, likes: undefined, pipelineTag: undefined, library: undefined, url: "https://huggingface.co/big/model" },
			{ id: "odd/model", downloads: undefined, likes: undefined, pipelineTag: "text-generation", library: undefined, url: "https://huggingface.co/odd/model" },
		]);
	});

	it("falls back to the id scan when no heading names a repository", () => {
		expect(parseModelSearchResult("### Results\nsee ab/cd").map((m) => m.id)).toEqual(["ab/cd"]);
	});

	it("answers no model for an object without a container", () => {
		expect(parseModelSearchResult(7)).toEqual([]);
	});
});
