// @vitest-environment node
/**
 * The portable Ollama install end to end, on real sockets and real files:
 * Electron's `net` is stood in for by Node's http (the GitHub release URL is
 * served by a local server), the archive is a real .tgz or .zip extracted by
 * the real tar or unzipper, and `ollama serve` is a local server that the
 * spawn stand-in starts listening.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const GITHUB = "https://github.com/ollama/ollama/releases/latest/download";

const world = vi.hoisted(() => ({
	userData: "",
	releaseBase: "",
	systemPaths: [] as string[],
	windows: false,
	downloads: [] as string[],
	spawned: [] as Array<{ binary: string; args: string[]; env: NodeJS.ProcessEnv }>,
	startServer: (): void => undefined,
	shell: [] as Array<{ file: string; args: string[] }>,
	pids: "",
	shellFails: false,
}));

vi.mock("electron", async () => {
	const http = await vi.importActual<typeof import("node:http")>("node:http");
	const local = (url: string) => (url.startsWith(GITHUB) ? `${world.releaseBase}${url.slice(GITHUB.length)}` : url);
	return {
		app: { getPath: () => world.userData },
		net: {
			request: (options: string | { method: string; url: string }) => {
				const url = typeof options === "string" ? options : options.url;
				if (url.startsWith(GITHUB)) world.downloads.push(url);
				// A fresh connection each time: Node's pool could hand a request the
				// socket an earlier test's server just closed (Electron's net retries
				// such a socket; Node answers ECONNRESET, read as "no server").
				const req = http.request(local(url), {
					method: typeof options === "string" ? "GET" : options.method,
					agent: false,
				});
				// Like Electron's net, send a written body with its length (Node's
				// client would send a DELETE body unframed).
				const chunks: Buffer[] = [];
				const send = req.end.bind(req);
				req.write = ((chunk: string) => chunks.push(Buffer.from(chunk)) > 0) as typeof req.write;
				req.end = (() => {
					const body = Buffer.concat(chunks);
					if (body.length) req.setHeader("Content-Length", body.length);
					return body.length ? send(body) : send();
				}) as typeof req.end;
				return req;
			},
		},
	};
});

vi.mock("../../platform", () => ({
	getOllamaExecutablePaths: () => world.systemPaths,
	isWindows: () => world.windows,
	isUnix: () => !world.windows,
}));

vi.mock("node:child_process", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	return {
		...actual,
		spawn: (binary: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
			world.spawned.push({ binary, args, env: options.env });
			world.startServer();
			return { unref: () => undefined };
		},
		execFile: (file: string, args: string[], callback: (error: Error | null, out?: { stdout: string; stderr: string }) => void) => {
			if (file === "tar") {
				// The real tar, given the archive by its name from its own folder:
				// Git's GNU tar on Windows reads the `C:` of a full path as a remote host.
				const [mode, archive, ...rest] = args;
				actual.execFile(file, [mode, path.basename(archive), ...rest], { cwd: path.dirname(archive) }, (error, stdout, stderr) =>
					callback(error, { stdout, stderr }),
				);
				return;
			}
			world.shell.push({ file, args });
			if (world.shellFails) callback(new Error(`${file} failed`));
			else callback(null, { stdout: world.pids, stderr: "" });
		},
	};
});

import { deleteModel, ensureOllamaReady, type EnsureProgress, isServerRunning } from "../ollama-portable";

/** A minimal stored (uncompressed) zip, as the Windows release ships one. */
function zipOf(entries: Array<{ name: string; data: Buffer }>): Buffer {
	const table = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc32 = (data: Buffer) => {
		let c = 0xffffffff;
		for (const byte of data) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const { name, data } of entries) {
		const fileName = Buffer.from(name);
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt32LE(crc32(data), 14);
		local.writeUInt32LE(data.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(fileName.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt32LE(crc32(data), 16);
		central.writeUInt32LE(data.length, 20);
		central.writeUInt32LE(data.length, 24);
		central.writeUInt16LE(fileName.length, 28);
		central.writeUInt32LE(offset, 42);
		locals.push(local, fileName, data);
		centrals.push(central, fileName);
		offset += 30 + fileName.length + data.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

/** A .tgz holding the given files, built by the real tar. */
function tgzOf(files: Record<string, string>): Buffer {
	const source = mkdtempSync(path.join(tmpdir(), "ollama-tgz-src-"));
	try {
		for (const [name, content] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
			writeFileSync(path.join(source, name), content);
		}
		// Named from the folder it lands in, so that no drive letter reaches tar.
		const name = `${path.basename(source)}.tgz`;
		const archive = path.join(source, "..", name);
		execFileSync("tar", ["-czf", path.join("..", name), ...Object.keys(files)], { cwd: source });
		const bytes = readFileSync(archive);
		rmSync(archive, { force: true });
		return bytes;
	} finally {
		rmSync(source, { recursive: true, force: true });
	}
}

/** The release assets the local "GitHub" serves, by file name. */
const assets = new Map<string, { status: number; body: Buffer }>();
let release: Server;
/** The local "ollama serve": listens once spawned. */
let ollama: Server;
let ollamaUrl = "";
let ollamaPort = 0;
const deletes: Array<{ status: number; body: string }> = [];
const deleteRequests: string[] = [];
/** A server that accepts and never answers. */
let blackHole: Server;
let blackHoleUrl = "";

async function listen(server: Server, port = 0): Promise<number> {
	await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
	return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
	if (!server.listening) return;
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
}

function platform(name: NodeJS.Platform, arch = "x64"): void {
	Object.defineProperty(process, "platform", { value: name, configurable: true });
	Object.defineProperty(process, "arch", { value: arch, configurable: true });
}

const realPlatform = process.platform;
const realArch = process.arch;

beforeAll(async () => {
	release = createServer((req, res) => {
		const asset = assets.get(path.posix.basename(req.url ?? ""));
		if (!asset) {
			res.writeHead(404).end();
			return;
		}
		res.writeHead(asset.status, { "content-length": asset.body.length });
		res.end(asset.body);
	});
	world.releaseBase = `http://127.0.0.1:${await listen(release)}`;

	ollama = createServer((req, res) => {
		if (req.url === "/api/delete") {
			let body = "";
			req.on("data", (c: Buffer) => {
				body += c.toString();
			});
			req.on("end", () => {
				deleteRequests.push(`${req.method} ${req.headers["content-type"]} ${body}`);
				const reply = deletes.shift() ?? { status: 200, body: "" };
				res.writeHead(reply.status).end(reply.body);
			});
			return;
		}
		res.writeHead(200, { "content-type": "application/json" }).end('{"version":"0.12.0"}');
	});
	ollamaPort = await listen(ollama);
	await close(ollama);
	ollamaUrl = `http://127.0.0.1:${ollamaPort}`;

	blackHole = createServer(() => undefined);
	blackHoleUrl = `http://127.0.0.1:${await listen(blackHole)}`;
});

afterAll(async () => {
	await close(release);
	await close(ollama);
	await close(blackHole);
});

beforeEach(() => {
	world.userData = mkdtempSync(path.join(tmpdir(), "ollama-portable-"));
	world.systemPaths = [];
	world.windows = false;
	world.downloads = [];
	world.spawned = [];
	world.shell = [];
	world.pids = "";
	world.shellFails = false;
	world.startServer = () => {
		if (!ollama.listening) ollama.listen(ollamaPort, "127.0.0.1");
	};
	assets.clear();
	deletes.length = 0;
	deleteRequests.length = 0;
	vi.stubEnv("OLLAMA_CONTEXT_LENGTH", "");
});

afterEach(async () => {
	platform(realPlatform, realArch);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.useRealTimers();
	await close(ollama);
	blackHole.closeAllConnections();
	rmSync(world.userData, { recursive: true, force: true });
});

function progress(): { events: EnsureProgress[]; onProgress: (p: EnsureProgress) => void } {
	const events: EnsureProgress[] = [];
	return { events, onProgress: (p) => events.push(p) };
}

/** A file standing for a system-wide ollama. */
function systemOllama(): string {
	const file = path.join(world.userData, "system", "ollama");
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, "");
	world.systemPaths = [path.join(world.userData, "nowhere", "ollama"), file];
	return file;
}

/** Start the local "ollama serve" and wait until it listens. */
async function serving(): Promise<void> {
	world.startServer();
	if (!ollama.listening) await new Promise((resolve) => ollama.once("listening", resolve));
}

const dist = () => path.join(world.userData, "ollama", "dist");
const marker = () => path.join(world.userData, "ollama", ".server-ctx");

describe("a server already running", () => {
	it("is used as it is when it is the system's", async () => {
		systemOllama();
		await serving();
		const { events, onProgress } = progress();
		expect(await ensureOllamaReady(`${ollamaUrl}/`, onProgress)).toEqual({
			success: true,
			running: true,
			url: `${ollamaUrl}/`,
			managed: false,
		});
		expect(events).toEqual([{ phase: "ready", percentage: 100, message: "Ollama est prêt." }]);
		expect(world.spawned).toEqual([]);
	});

	it("is never restarted when it is the system's, even when asked", async () => {
		systemOllama();
		await serving();
		const { events, onProgress } = progress();
		expect(await ensureOllamaReady(ollamaUrl, onProgress, { forceRestart: true })).toEqual({
			success: true,
			running: true,
			url: ollamaUrl,
			managed: false,
		});
		expect(events.at(-1)?.message).toBe("Ollama (système) est prêt.");
		expect(world.shell).toEqual([]);
		expect(world.spawned).toEqual([]);
	});
});

describe("the portable install", () => {
	it("downloads the Linux archive, extracts it with tar and serves with the app's models folder", async () => {
		platform("linux", "arm64");
		assets.set("ollama-linux-arm64.tgz", { status: 200, body: tgzOf({ "bin/ollama": "#!/bin/sh\n" }) });
		vi.stubEnv("OLLAMA_CONTEXT_LENGTH", "16384");
		const { events, onProgress } = progress();

		const result = await ensureOllamaReady(ollamaUrl, onProgress);

		const binary = path.join(dist(), "bin", "ollama");
		expect(result).toEqual({ success: true, running: true, url: ollamaUrl, managed: true, binaryPath: binary });
		expect(world.downloads).toEqual([`${GITHUB}/ollama-linux-arm64.tgz`]);
		expect(events.map((e) => e.phase)).toEqual(["resolving", "downloading", "downloading", "extracting", "starting", "ready"]);
		expect(events[2]).toEqual({ phase: "downloading", percentage: 100, message: "Téléchargement d'Ollama… 100%" });
		expect(existsSync(path.join(world.userData, "ollama", "ollama-linux-arm64.tgz"))).toBe(false);
		if (realPlatform !== "win32") expect(statSync(binary).mode & 0o777).toBe(0o755);
		expect(world.spawned).toHaveLength(1);
		expect(world.spawned[0]).toMatchObject({ binary, args: ["serve"] });
		expect(world.spawned[0].env).toMatchObject({
			OLLAMA_HOST: `127.0.0.1:${ollamaPort}`,
			OLLAMA_CONTEXT_LENGTH: "16384",
			OLLAMA_MODELS: path.join(world.userData, "ollama", "models"),
		});
		expect(readFileSync(marker(), "utf-8")).toBe("16384");
	});

	it("downloads the Windows zip, finds the binary in a sub-folder, then restarts its own server when asked", async () => {
		platform("win32");
		world.windows = true;
		assets.set("ollama-windows-amd64.zip", {
			status: 200,
			body: zipOf([
				{ name: "ollama-dist/readme.txt", data: Buffer.from("hello") },
				{ name: "ollama-dist/lib/ollama.exe", data: Buffer.from("MZ") },
			]),
		});
		const first = await ensureOllamaReady(ollamaUrl, progress().onProgress);
		const binary = path.join(dist(), "ollama-dist", "lib", "ollama.exe");
		expect(first).toMatchObject({ success: true, managed: true, binaryPath: binary });
		expect(readFileSync(marker(), "utf-8")).toBe("8192");

		const { events, onProgress } = progress();
		const again = await ensureOllamaReady(ollamaUrl, onProgress, { forceRestart: true });

		expect(again).toMatchObject({ success: true, managed: true, binaryPath: binary });
		expect(world.downloads).toHaveLength(1);
		expect(world.shell).toHaveLength(1);
		expect(world.shell[0].file).toBe("powershell");
		expect(world.shell[0].args.at(-1)).toContain(`-LocalPort ${ollamaPort} -State Listen`);
		expect(events.map((e) => e.message)).toContain("Redémarrage du serveur Ollama (contexte élargi)…");
	});

	it("restarts once a server of its own that ran with another context, stopping it by port", async () => {
		platform("linux");
		mkdirSync(dist(), { recursive: true });
		writeFileSync(path.join(dist(), "ollama"), "");
		writeFileSync(marker(), "4096");
		await serving();
		world.pids = "4242\n4343\n";
		const kill = vi.spyOn(process, "kill").mockImplementation((pid) => {
			if (pid === 4343) throw new Error("ESRCH");
			return true;
		});

		const result = await ensureOllamaReady(ollamaUrl, progress().onProgress);

		expect(result).toMatchObject({ success: true, managed: true, binaryPath: path.join(dist(), "ollama") });
		expect(world.shell).toEqual([{ file: "sh", args: ["-c", `lsof -ti tcp:${ollamaPort} -sTCP:LISTEN || true`] }]);
		expect(kill.mock.calls).toEqual([
			[4242, "SIGTERM"],
			[4343, "SIGTERM"],
		]);
		expect(readFileSync(marker(), "utf-8")).toBe("8192");

		world.shell = [];
		expect(await ensureOllamaReady(ollamaUrl, progress().onProgress)).toMatchObject({ success: true, managed: true });
		expect(world.shell).toEqual([]);
	});

	it("goes on when the old server cannot be stopped", async () => {
		platform("linux");
		mkdirSync(dist(), { recursive: true });
		writeFileSync(path.join(dist(), "ollama"), "");
		await serving();
		world.shellFails = true;
		expect(await ensureOllamaReady(ollamaUrl, progress().onProgress)).toMatchObject({ success: true, managed: true });
		expect(world.shell).toHaveLength(1);
	});

	it("names the HTTP status of a failed download", async () => {
		platform("linux");
		assets.set("ollama-linux-amd64.tgz", { status: 503, body: Buffer.from("busy") });
		expect(await ensureOllamaReady(ollamaUrl, progress().onProgress)).toEqual({
			success: false,
			running: false,
			url: ollamaUrl,
			managed: false,
			error: `HTTP 503 en téléchargeant ${GITHUB}/ollama-linux-amd64.tgz`,
		});
	});

	it("says so when the archive holds no ollama binary", async () => {
		platform("darwin", "arm64");
		assets.set("ollama-darwin.tgz", { status: 200, body: tgzOf({ "docs/README": "nothing here" }) });
		const result = await ensureOllamaReady(ollamaUrl, progress().onProgress);
		expect(world.downloads).toEqual([`${GITHUB}/ollama-darwin.tgz`]);
		expect(result.error).toBe("Ollama a été téléchargé mais le binaire est introuvable après extraction.");
	});

	it("refuses a platform without a release", async () => {
		platform("aix");
		const result = await ensureOllamaReady(ollamaUrl, progress().onProgress);
		expect(result.success).toBe(false);
		expect(result.error).toContain("Plateforme non supportée");
		expect(result.error).toContain("(aix/x64)");
		expect(world.downloads).toEqual([]);
	});

	it("gives up when the started server never answers", async () => {
		systemOllama();
		world.startServer = () => undefined;
		vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
		const asked = ensureOllamaReady(blackHoleUrl, progress().onProgress);
		await vi.advanceTimersByTimeAsync(40_000);
		expect(await asked).toEqual({
			success: false,
			running: false,
			url: blackHoleUrl,
			managed: false,
			binaryPath: world.systemPaths[1],
			error: `Ollama a démarré mais n'a pas répondu sur ${blackHoleUrl} dans le délai imparti.`,
		});
		expect(world.spawned).toHaveLength(1);
		expect(world.spawned[0].env.OLLAMA_MODELS).toBeUndefined();
	});
});

describe("isServerRunning", () => {
	it("answers no when nothing listens, and no for an address it cannot ask", async () => {
		expect(await isServerRunning(ollamaUrl)).toBe(false);
		expect(await isServerRunning("not a url")).toBe(false);
	});
});

describe("deleteModel", () => {
	beforeEach(serving);

	it("asks the server to delete the model by name", async () => {
		expect(await deleteModel(`${ollamaUrl}/`, "llama3:8b")).toEqual({ success: true });
		expect(deleteRequests).toEqual(['DELETE application/json {"name":"llama3:8b"}']);
	});

	it("names the status and the server's words when it refuses", async () => {
		deletes.push({ status: 404, body: '{"error":"model not found"}' }, { status: 500, body: "" });
		expect(await deleteModel(ollamaUrl, "ghost")).toEqual({
			success: false,
			error: 'HTTP 404: {"error":"model not found"}',
		});
		expect(await deleteModel(ollamaUrl, "ghost")).toEqual({ success: false, error: "HTTP 500" });
	});

	it("passes on a connection failure and an address it cannot ask", async () => {
		await close(ollama);
		expect((await deleteModel(ollamaUrl, "x")).error).toMatch(/ECONNREFUSED/);
		expect((await deleteModel("not a url", "x")).success).toBe(false);
	});
});
