import { describe, expect, it } from "vitest";
import {
	buildLandingUrl,
	deriveLandingCandidates,
	isBrowsableUrl,
	normalizeLandingPath,
	resolveAddressInput,
	sameAddress,
	routeFromFilePath,
} from "../emulator-landing";

/** The first landing guess, as the emulator takes it. */
function firstLanding(...args: Parameters<typeof deriveLandingCandidates>) {
	return deriveLandingCandidates(...args)[0] ?? null;
}

/** Construit un patch git minimal à partir des lignes ajoutées. */
function patch(...lines: string[]): string {
	return ["@@ -0,0 +1 @@", ...lines.map((line) => `+${line}`)].join("\n");
}

describe("deriveLandingCandidates — déclarations de routes", () => {
	it("substitue [controller] au nom de la classe ASP.NET", () => {
		const guess = firstLanding([
			{
				path: "src/Rag.Api/Controllers/DocumentsController.cs",
				patch: patch(
					"[ApiController]",
					'[Route("api/[controller]")]',
					"public class DocumentsController : ControllerBase",
				),
			},
		]);
		expect(guess).toEqual({
			path: "/api/documents",
			source: "route-declaration",
			file: "src/Rag.Api/Controllers/DocumentsController.cs",
		});
	});

	it("retombe sur le nom du fichier quand la classe n'est pas dans le patch", () => {
		const guess = firstLanding([
			{
				path: "src/Api/Controllers/NamespacesController.cs",
				patch: patch('[Route("api/[controller]")]'),
			},
		]);
		expect(guess?.path).toBe("/api/namespaces");
	});

	it("coupe la route au premier segment dynamique", () => {
		const guess = firstLanding([
			{
				path: "src/Api/Controllers/UsersController.cs",
				patch: patch('[Route("api/users/{id:int}/roles")]'),
			},
		]);
		expect(guess?.path).toBe("/api/users");
	});

	it("lit une Minimal API .NET", () => {
		const guess = firstLanding([
			{
				path: "src/Api/Program.cs",
				patch: patch('app.MapGet("/health", () => Results.Ok());'),
			},
		]);
		expect(guess?.path).toBe("/health");
	});

	it("lit un contrôleur NestJS et une route Express", () => {
		expect(
			firstLanding([
				{ path: "src/documents/documents.controller.ts", patch: patch("@Controller('documents')") },
			])?.path,
		).toBe("/documents");
		expect(
			firstLanding([
				{ path: "server/api.js", patch: patch('app.get("/api/reports", handler);') },
			])?.path,
		).toBe("/api/reports");
	});

	it("lit une Route React et une route Angular", () => {
		expect(
			firstLanding([
				{ path: "src/App.tsx", patch: patch('<Route path="/settings" element={<Settings />} />') },
			])?.path,
		).toBe("/settings");
		expect(
			firstLanding([
				{
					path: "src/app/app-routing.module.ts",
					patch: patch("{ path: 'invoices', component: InvoicesComponent },"),
				},
			])?.path,
		).toBe("/invoices");
	});

	it("ignore `path:` hors d'un fichier de routes", () => {
		expect(
			deriveLandingCandidates([
				{ path: "src/config/build.ts", patch: patch("{ path: 'dist/assets' }") },
			]),
		).toEqual([]);
	});

	it("lit FastAPI, Django et Spring", () => {
		expect(
			firstLanding([{ path: "app/main.py", patch: patch('@app.get("/items")') }])?.path,
		).toBe("/items");
		expect(
			firstLanding([
				{ path: "project/urls.py", patch: patch('path("reports/", views.reports),') },
			])?.path,
		).toBe("/reports");
		expect(
			firstLanding([
				{
					path: "src/main/java/app/OrderController.java",
					patch: patch('@RequestMapping("/orders")'),
				},
			])?.path,
		).toBe("/orders");
	});

	it("ignore une URL absolue trouvée dans une déclaration", () => {
		expect(
			deriveLandingCandidates([
				{ path: "src/app.ts", patch: patch('app.use("https://cdn.example.com/assets")') },
			]),
		).toEqual([]);
	});

	it("ne lit que les lignes ajoutées", () => {
		const removed = ["@@ -1 +0,0 @@", '-[Route("api/legacy")]'].join("\n");
		expect(
			deriveLandingCandidates([
				{ path: "src/Api/Controllers/LegacyController.cs", patch: removed },
			]),
		).toEqual([]);
	});
});

describe("routeFromFilePath — conventions de nommage", () => {
	it.each([
		["apps/web/app/dashboard/page.tsx", "/dashboard"],
		["app/(marketing)/pricing/page.tsx", "/pricing"],
		["pages/reports/index.tsx", "/reports"],
		["pages/about.vue", "/about"],
		["src/routes/blog/+page.svelte", "/blog"],
		["app/routes/invoices.new.tsx", "/invoices/new"],
	])("%s → %s", (filePath, expected) => {
		expect(routeFromFilePath(filePath)).toBe(expected);
	});

	it("s'arrête avant un segment dynamique", () => {
		expect(routeFromFilePath("app/users/[id]/page.tsx")).toBe("/users");
	});

	it("rend null pour un fichier qui n'est pas une page", () => {
		expect(routeFromFilePath("src/components/Button.tsx")).toBeNull();
	});
});

describe("deriveLandingCandidates — ordre et repli", () => {
	it("préfère une route déclarée à une page conventionnelle", () => {
		const candidates = deriveLandingCandidates([
			{ path: "app/reports/page.tsx" },
			{ path: "src/Api/Controllers/ReportsController.cs", patch: patch('[Route("api/reports")]') },
		]);
		expect(candidates.map((candidate) => candidate.source)).toEqual([
			"route-declaration",
			"file-route",
		]);
	});

	it("à preuve égale, la route la plus courte passe devant", () => {
		const candidates = deriveLandingCandidates([
			{ path: "src/Api/Controllers/AController.cs", patch: patch('[Route("api/a/deep/deeper")]') },
			{ path: "src/Api/Controllers/BController.cs", patch: patch('[Route("api/b")]') },
		]);
		expect(candidates[0].path).toBe("/api/b");
	});

	it("propose le profil de lancement puis la doc d'API quand le diff ne dit rien", () => {
		expect(
			deriveLandingCandidates([], { framework: "dotnet", launchPath: "swagger/index.html" }),
		).toEqual([
			{ path: "/swagger/index.html", source: "launch-profile" },
			{ path: "/swagger", source: "api-docs" },
		]);
		expect(firstLanding([], { framework: "fastapi" })?.path).toBe("/docs");
		expect(firstLanding([], { framework: "vite" })).toBeNull();
	});

	it("ne rend rien quand il n'y a ni diff ni framework connu", () => {
		expect(firstLanding([])).toBeNull();
	});
});

describe("normalizeLandingPath / buildLandingUrl", () => {
	it.each([
		["swagger", "/swagger"],
		["/swagger/", "/swagger"],
		["/", "/"],
		["  ", null],
		[undefined, null],
	])("%s → %s", (input, expected) => {
		expect(normalizeLandingPath(input)).toBe(expected);
	});

	it("colle le chemin sur l'origine du serveur", () => {
		expect(buildLandingUrl("http://localhost:5000", "/api/documents")).toBe(
			"http://localhost:5000/api/documents",
		);
		expect(buildLandingUrl("http://localhost:5000/", "swagger")).toBe(
			"http://localhost:5000/swagger",
		);
	});

	it("rend l'URL de base telle quelle pour la racine", () => {
		expect(buildLandingUrl("http://localhost:5000", "/")).toBe("http://localhost:5000");
		expect(buildLandingUrl("http://localhost:5000", null)).toBe("http://localhost:5000");
	});
});

describe("resolveAddressInput", () => {
	const base = "http://localhost:5000/api/documents";

	it("résout une entrée relative contre le serveur", () => {
		expect(resolveAddressInput("/swagger", base)).toBe("http://localhost:5000/swagger");
		expect(resolveAddressInput("swagger", base)).toBe("http://localhost:5000/api/swagger");
	});

	it("garde une URL absolue", () => {
		expect(resolveAddressInput("https://example.com/x", base)).toBe("https://example.com/x");
	});

	it("reconnaît un hôte avec un port", () => {
		expect(resolveAddressInput("localhost:5001/health", base)).toBe(
			"http://localhost:5001/health",
		);
		expect(resolveAddressInput("example.com", base)).toBe("http://example.com/");
	});

	it("refuse un schéma qui n'est pas http(s)", () => {
		expect(resolveAddressInput("javascript:alert(1)", base)).toBeNull();
		expect(resolveAddressInput("file:///etc/passwd", base)).toBeNull();
		expect(resolveAddressInput("   ", base)).toBeNull();
	});
});

describe("isBrowsableUrl", () => {
	it("accepte ce que le navigateur du système sait ouvrir", () => {
		expect(isBrowsableUrl("http://localhost:5000/swagger")).toBe(true);
		expect(isBrowsableUrl("https://example.com")).toBe(true);
	});

	it("refuse ce qu'un <webview> annonce quand il n'a rien chargé", () => {
		// Les deux valeurs qui arrivaient jusqu'au bouton « Ouvrir dans le
		// navigateur », où elles ne pouvaient produire qu'un refus de schéma.
		expect(isBrowsableUrl("about:blank")).toBe(false);
		expect(isBrowsableUrl("chrome-error://chromewebdata/")).toBe(false);
	});

	it("refuse l'absence d'adresse et ce qui n'en est pas une", () => {
		expect(isBrowsableUrl(null)).toBe(false);
		expect(isBrowsableUrl(undefined)).toBe(false);
		expect(isBrowsableUrl("")).toBe(false);
		expect(isBrowsableUrl("/swagger")).toBe(false);
		expect(isBrowsableUrl("file:///etc/passwd")).toBe(false);
		expect(isBrowsableUrl("javascript:alert(1)")).toBe(false);
	});
});

describe("sameAddress", () => {
	it("reconnaît la même adresse écrite autrement", () => {
		// Ce que le serveur rend quand on lui demande sa racine.
		expect(sameAddress("http://localhost:5000", "http://localhost:5000/")).toBe(
			true,
		);
	});

	it("distingue deux pages", () => {
		expect(
			sameAddress("http://localhost:5000/", "http://localhost:5000/swagger"),
		).toBe(false);
		expect(sameAddress("http://localhost:5000", null)).toBe(false);
	});
});
