/**
 * Tests pour les images d'issues GitHub et GitLab.
 *
 * Bout en bout sur un `fetch` simulé : une issue dont le corps cite une image
 * de l'instance, une d'un autre hôte, et l'image atterrit dans `attachments/`.
 * Le jeton ne part que vers l'hôte de l'instance, jamais vers la redirection.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	attachGitHubIssueImages,
	attachGitLabIssueImages,
	downloadIssueImages,
	issueImageUrls,
	MAX_ISSUE_IMAGE_BYTES,
	MAX_ISSUE_IMAGES,
	sameHost,
	saveIssueImages,
	sniffImage,
} from "../issue-attachments";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

interface Call {
	url: string;
	headers: Record<string, string>;
}

function fakeFetch(
	routes: Record<string, () => Response>,
	calls: Call[],
): typeof fetch {
	return (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({
			url,
			headers: (init?.headers ?? {}) as Record<string, string>,
		});
		const route = routes[url];
		return route ? route() : new Response("missing", { status: 404 });
	}) as typeof fetch;
}

const dirs: string[] = [];
function specDir(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "issue-img-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("issueImageUrls", () => {
	it("lit le Markdown et le HTML, résout le relatif, sans doublon", () => {
		const body = [
			"![capture](https://github.com/user-attachments/assets/abc)",
			'<img width="300" src="https://github.com/user-attachments/assets/abc">',
			"![up](/uploads/0123456789abcdef0123456789abcdef/err.png)",
			"![js](javascript:alert(1))",
		].join("\n");
		expect(issueImageUrls(body, "https://gitlab.acme.test/grp/app/")).toEqual([
			"https://github.com/user-attachments/assets/abc",
			"https://gitlab.acme.test/uploads/0123456789abcdef0123456789abcdef/err.png",
		]);
	});

	it("reconnaît une image à ses octets, pas à son nom", () => {
		expect(sniffImage(PNG)?.extension).toBe("png");
		expect(sniffImage(Buffer.from("<html>"))).toBeNull();
	});

	it("reconnaît JPEG, GIF, WebP et BMP, et rien d'approchant", () => {
		expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.mimeType).toBe("image/jpeg");
		expect(sniffImage(Buffer.from([0xff, 0xd8, 0x00]))).toBeNull();
		expect(sniffImage(Buffer.from([0xff, 0x00, 0xff]))).toBeNull();
		expect(sniffImage(Buffer.from([0xff, 0xd8]))).toBeNull();
		expect(sniffImage(Buffer.from("GIF87a...."))).toEqual({ mimeType: "image/gif", extension: "gif" });
		expect(sniffImage(Buffer.from("GIF89a...."))).toEqual({ mimeType: "image/gif", extension: "gif" });
		expect(sniffImage(Buffer.from("RIFF\0\0\0\0WEBPVP8 "))).toEqual({
			mimeType: "image/webp",
			extension: "webp",
		});
		expect(sniffImage(Buffer.from("RIFF\0\0\0\0WAVEfmt "))).toBeNull();
		expect(sniffImage(Buffer.from("BM\0\0"))).toEqual({ mimeType: "image/bmp", extension: "bmp" });
	});

	it("ne lit rien d'un corps vide et saute une URL qui n'en est pas une", () => {
		expect(issueImageUrls("", "https://github.com/")).toEqual([]);
		expect(issueImageUrls("![x](http://[bad)\n![y](https://github.com/a.png)", "https://github.com/")).toEqual([
			"https://github.com/a.png",
		]);
	});

	it("compare les hôtes sans casse, et refuse ce qui n'est pas une URL", () => {
		expect(sameHost("https://GitHub.com/a", "github.com")).toBe(true);
		expect(sameHost("not a url", "github.com")).toBe(false);
	});
});

describe("attachGitHubIssueImages", () => {
	it("écrit l'image de l'issue dans attachments/, le jeton ne quittant pas github.com", async () => {
		const calls: Call[] = [];
		const signed =
			"https://private-user-images.githubusercontent.com/1/abc.png?jwt=x";
		const fetchImpl = fakeFetch(
			{
				"https://github.com/user-attachments/assets/abc": () =>
					new Response(null, { status: 302, headers: { location: signed } }),
				[signed]: () => new Response(PNG),
				"https://github.com/acme/app/assets/2": () =>
					new Response("<html>login</html>"),
			},
			calls,
		);
		const dir = specDir();
		const body = [
			"Voir la capture :",
			"![err](https://github.com/user-attachments/assets/abc)",
			"![ailleurs](https://evil.example.test/steal.png)",
			"![html](https://github.com/acme/app/assets/2)",
		].join("\n");

		const written = await attachGitHubIssueImages("ghp_tok", body, 42, dir, fetchImpl);

		expect(written).toEqual(["github-42-image-1.png"]);
		expect(readdirSync(path.join(dir, "attachments"))).toEqual([
			"github-42-image-1.png",
		]);
		expect(readFileSync(path.join(dir, "attachments", written[0]))).toEqual(PNG);
		const hosts = calls.map((c) => new URL(c.url).host);
		expect(hosts).not.toContain("evil.example.test");
		for (const call of calls) {
			const authorized = Object.keys(call.headers).includes("Authorization");
			expect(authorized).toBe(new URL(call.url).host === "github.com");
		}
	});

	it("plafonne le nombre et la taille, et n'échoue jamais", async () => {
		const routes: Record<string, () => Response> = {};
		const lines: string[] = [];
		for (let i = 0; i < MAX_ISSUE_IMAGES + 3; i++) {
			const url = `https://github.com/user-attachments/assets/${i}`;
			routes[url] = () => new Response(Buffer.concat([PNG, Buffer.from([i])]));
			lines.push(`![${i}](${url})`);
		}
		const big = "https://github.com/user-attachments/assets/big";
		routes[big] = () =>
			new Response(Buffer.concat([PNG, Buffer.alloc(MAX_ISSUE_IMAGE_BYTES)]));
		const boom = "https://github.com/user-attachments/assets/boom";
		routes[boom] = () => {
			throw new Error("reset");
		};
		const dir = specDir();
		const written = await attachGitHubIssueImages(
			"tok",
			[`![b](${big})`, `![x](${boom})`, ...lines].join("\n"),
			7,
			dir,
			fakeFetch(routes, []),
		);
		expect(written).toHaveLength(MAX_ISSUE_IMAGES);
	});
});

describe("attachGitLabIssueImages", () => {
	it("demande un upload par l'API de l'instance, avec PRIVATE-TOKEN", async () => {
		const calls: Call[] = [];
		const secret = "0123456789abcdef0123456789abcdef";
		const api = `https://gitlab.acme.test/api/v4/projects/grp%2Fapp/uploads/${secret}/err.png`;
		const dir = specDir();
		const written = await attachGitLabIssueImages(
			"glpat-tok",
			"https://gitlab.acme.test",
			"grp/app",
			`![err](/uploads/${secret}/err.png)\n![x](https://gitlab.com/uploads/${secret}/x.png)`,
			5,
			dir,
			fakeFetch({ [api]: () => new Response(PNG) }, calls),
		);
		expect(written).toEqual(["gitlab-5-image-1.png"]);
		expect(calls.map((c) => c.url)).toEqual([api]);
		expect(calls[0].headers["PRIVATE-TOKEN"]).toBe("glpat-tok");
	});
});

describe("downloadIssueImages", () => {
	const source = { host: "github.com", headers: { Authorization: "Bearer tok" } };
	const url = (name: string) => `https://github.com/user-attachments/assets/${name}`;

	it("ignore ce qu'une redirection, une réponse ou un octet ne permet pas de garder", async () => {
		const routes: Record<string, () => Response> = {
			// Redirection sans destination, ou vers http.
			[url("nowhere")]: () => new Response(null, { status: 302 }),
			[url("plain")]: () =>
				new Response(null, { status: 301, headers: { location: "http://cdn.example.test/a.png" } }),
			// Redirection vers un stockage qui refuse.
			[url("refused")]: () =>
				new Response(null, { status: 302, headers: { location: "https://cdn.example.test/r.png" } }),
			"https://cdn.example.test/r.png": () => new Response("no", { status: 403 }),
			// "missing" n'a pas de route : 404. Taille annoncée trop grande, corps vide.
			[url("huge")]: () =>
				new Response(PNG, { headers: { "content-length": String(MAX_ISSUE_IMAGE_BYTES + 1) } }),
			[url("empty")]: () => new Response(Buffer.alloc(0)),
			// La même image deux fois sous deux adresses.
			[url("one")]: () => new Response(PNG),
			[url("again")]: () => new Response(PNG),
		};
		const calls: Call[] = [];
		const body = ["nowhere", "plain", "refused", "missing", "huge", "empty", "one", "again"]
			.map((name) => `![${name}](${url(name)})`)
			.join("\n");
		const images = await downloadIssueImages(body, "https://github.com/", source, "p", fakeFetch(routes, calls));
		expect(images.map((image) => image.filename)).toEqual(["p-image-1.png"]);
		expect(calls.map((call) => call.url)).not.toContain("http://cdn.example.test/a.png");
		const followed = calls.find((call) => call.url === "https://cdn.example.test/r.png");
		expect(followed?.headers).toEqual({});
	});

	it("ne demande rien quand la réécriture échoue ou quitte l'hôte", async () => {
		const calls: Call[] = [];
		const rewrites = [
			() => {
				throw new Error("bad");
			},
			() => "https://elsewhere.example.test/a.png",
		];
		for (const rewrite of rewrites) {
			const images = await downloadIssueImages(
				`![a](${url("a")})`,
				"https://github.com/",
				{ ...source, rewrite },
				"p",
				fakeFetch({}, calls),
			);
			expect(images).toEqual([]);
		}
		expect(calls).toEqual([]);
	});
});

describe("saveIssueImages", () => {
	const image = { filename: "a b/../c.png", mimeType: "image/png", data: PNG };

	it("n'écrit rien sans image, et un nom sans séparateur", () => {
		const dir = specDir();
		expect(saveIssueImages([], dir)).toEqual([]);
		expect(existsSync(path.join(dir, "attachments"))).toBe(false);
		expect(saveIssueImages([image], dir)).toEqual(["a_b_.._c.png"]);
	});

	it("n'échoue pas quand le dossier ou un fichier ne s'écrit pas", () => {
		const dir = specDir();
		// Un fichier là où irait le dossier attachments/.
		writeFileSync(path.join(dir, "attachments"), "");
		expect(saveIssueImages([image], dir)).toEqual([]);

		const other = specDir();
		// Un dossier là où irait le fichier.
		const blocked = path.join(other, "attachments", "a_b_.._c.png");
		mkdirSync(blocked, { recursive: true });
		expect(saveIssueImages([image, { ...image, filename: "ok.png" }], other)).toEqual(["ok.png"]);
	});
});

describe("attachGitHubIssueImages et attachGitLabIssueImages, sans images", () => {
	it("ne lit rien d'une issue sans corps", async () => {
		const calls: Call[] = [];
		expect(await attachGitHubIssueImages("tok", undefined, 1, specDir(), fakeFetch({}, calls))).toEqual([]);
		expect(
			await attachGitLabIssueImages("tok", "https://gitlab.acme.test", "grp/app", undefined, 1, specDir(), fakeFetch({}, calls)),
		).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("rend une liste vide quand tout échoue, sans lever", async () => {
		expect(
			await attachGitLabIssueImages("tok", "not a url", "grp/app", "![a](/x.png)", 1, specDir()),
		).toEqual([]);
		const failingDownload = (() => {
			throw new Error("boom");
		}) as unknown as typeof fetch;
		const dir = specDir();
		const image = "![a](https://github.com/user-attachments/assets/a)";
		expect(await attachGitHubIssueImages("tok", image, 2, dir, failingDownload)).toEqual([]);
	});

	it("demande une image GitLab hors uploads telle quelle, et un projet par son id", async () => {
		const calls: Call[] = [];
		const asset = "https://gitlab.acme.test/grp/app/-/raw/main/shot.png";
		const secret = "0123456789abcdef0123456789abcdef";
		const api = `https://gitlab.acme.test/api/v4/projects/42/uploads/${secret}/err.png`;
		const written = await attachGitLabIssueImages(
			"tok",
			"https://gitlab.acme.test",
			"42",
			`![a](${asset})\n![b](/uploads/${secret}/err.png)`,
			3,
			specDir(),
			fakeFetch({ [asset]: () => new Response(PNG), [api]: () => new Response(Buffer.from("GIF89a....")) }, calls),
		);
		expect(written).toEqual(["gitlab-3-image-1.png", "gitlab-3-image-2.gif"]);
		expect(calls.map((call) => call.url)).toEqual([asset, api]);
	});
});
