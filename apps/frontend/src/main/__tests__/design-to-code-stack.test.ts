/**
 * The stack Import Design writes for, read from real manifests in a temp
 * project: the web frameworks and their style library, .NET UI stacks, mobile
 * native stacks, a plain HTML page, the root before a sub-folder, and where
 * the design tokens live.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { detectProjectStack } from "../design-to-code-stack";

let root: string;

function put(rel: string, content = ""): void {
	const file = path.join(root, rel);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, content);
}

function pkg(deps: Record<string, string>, devDeps: Record<string, string> = {}, rel = "package.json"): void {
	put(rel, JSON.stringify({ dependencies: deps, devDependencies: devDeps }));
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "design-stack-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

const detected = () => detectProjectStack(root);

describe("a JavaScript project", () => {
	it("is named by its framework, the most specific first", () => {
		const cases: [Record<string, string>, string][] = [
			[{ expo: "1", react: "1" }, "react_native"],
			[{ next: "1", react: "1" }, "nextjs"],
			[{ nuxt: "1", vue: "1" }, "nuxt"],
			[{ "@angular/core": "1" }, "angular"],
			[{ svelte: "1" }, "svelte"],
			[{ vue: "1" }, "vue"],
			[{ react: "1" }, "react"],
		];
		for (const [deps, stack] of cases) {
			pkg(deps);
			expect(detected()).toMatchObject({ stack, evidence: ["package.json"] });
		}
	});

	it("carries its style library, except on React Native", () => {
		pkg({ react: "1" }, { tailwindcss: "4" });
		expect(detected().style).toBe("tailwind");
		pkg({ react: "1", "styled-components": "6" });
		expect(detected().style).toBe("styled_components");
		pkg({ vue: "1" }, { sass: "1" });
		expect(detected().style).toBe("scss");
		pkg({ react: "1" });
		expect(detected().style).toBeNull();
		pkg({ "react-native": "1" }, { tailwindcss: "4" });
		expect(detected()).toMatchObject({ stack: "react_native", style: null });
	});

	it("is not one when the manifest is broken, too large or names no framework", () => {
		put("package.json", "{ not json");
		expect(detected().stack).toBeNull();
		put("package.json", JSON.stringify({ dependencies: { react: "1" }, padding: "x".repeat(600 * 1024) }));
		expect(detected().stack).toBeNull();
		pkg({ lodash: "4" });
		expect(detected().stack).toBeNull();
		put("package.json", "{}");
		expect(detected().stack).toBeNull();
	});
});

describe("a .NET project", () => {
	const csproj = (body: string, rel = "App/App.csproj") => put(rel, `<Project ${body}></Project>`);

	it("is named by its UI stack", () => {
		const cases: [string, string][] = [
			["><PropertyGroup><UseMaui> true</UseMaui></PropertyGroup", "maui"],
			['><PackageReference Include="Avalonia" /', "avalonia"],
			["><PropertyGroup><UseWPF>true</UseWPF></PropertyGroup", "wpf"],
			['><PackageReference Include="Microsoft.WindowsAppSDK" /', "wpf"],
			['><PackageReference Include="Microsoft.AspNetCore.Components.Web" /', "blazor"],
			['Sdk="Microsoft.NET.Sdk.BlazorWebAssembly"', "blazor"],
		];
		for (const [body, stack] of cases) {
			csproj(body);
			expect(detected()).toMatchObject({ stack, evidence: [path.join("App", "App.csproj")] });
		}
	});

	it("is a web app only with Razor components, and a library is not a UI", () => {
		csproj('Sdk="Microsoft.NET.Sdk.Web"');
		expect(detected().stack).toBeNull();
		mkdirSync(path.join(root, "App", "Components"));
		expect(detected().stack).toBe("blazor");

		rmSync(path.join(root, "App"), { recursive: true });
		put("Lib/README.md", "not a project");
		csproj('Sdk="Microsoft.NET.Sdk"', "Lib/Lib.csproj");
		expect(detected().stack).toBeNull();
	});
});

describe("a native mobile project", () => {
	it("is Flutter only when its pubspec uses Flutter", () => {
		put("pubspec.yaml", "name: tool\ndependencies:\n  args: ^2.0.0\n");
		expect(detected().stack).toBeNull();
		put("pubspec.yaml", "name: app\ndependencies:\n  flutter:\n    sdk: flutter\n");
		expect(detected()).toMatchObject({ stack: "flutter", evidence: ["pubspec.yaml"] });
	});

	it("is Jetpack Compose when a Gradle file uses it", () => {
		put("app/build.gradle.kts", "plugins { id(\"com.android.application\") }");
		put("app/build.gradle", "android { buildFeatures { compose true } }");
		expect(detected()).toMatchObject({ stack: "jetpack_compose", evidence: [path.join("app", "build.gradle")] });
	});

	it("is SwiftUI with a Swift package or an Xcode project", () => {
		mkdirSync(path.join(root, "ios", "App.xcodeproj"), { recursive: true });
		expect(detected()).toMatchObject({ stack: "swiftui", evidence: [path.join("ios", "App.xcodeproj")] });
		put("ios/Package.swift", "// swift-tools-version:5.9");
		expect(detected().evidence).toEqual([path.join("ios", "Package.swift")]);
	});
});

describe("the project as a whole", () => {
	it("is read at its root before its sub-folders, which skip build and hidden ones", () => {
		pkg({ react: "1" }, {}, "node_modules/x/package.json");
		pkg({ vue: "1" }, {}, ".hidden/package.json");
		expect(detected().stack).toBeNull();
		pkg({ svelte: "1" }, {}, "web/package.json");
		expect(detected()).toMatchObject({ stack: "svelte", evidence: [path.join("web", "package.json")] });
		pkg({ next: "1" });
		expect(detected()).toMatchObject({ stack: "nextjs", evidence: ["package.json"] });
	});

	it("is a plain HTML page when only an index.html is found", () => {
		put("index.html", "<!doctype html>");
		expect(detected()).toEqual({ stack: "html", style: null, evidence: ["index.html"], designSystemPath: null });
	});

	it("points to its design tokens folder when there is a usual one", () => {
		put("src/theme", "a file, not a folder");
		mkdirSync(path.join(root, "styles"));
		pkg({ react: "1" });
		expect(detected().designSystemPath).toBe("styles");
		mkdirSync(path.join(root, "src", "styles"), { recursive: true });
		expect(detected().designSystemPath).toBe(path.join("src", "styles").replaceAll("\\", "/"));
	});

	it("is nothing for a folder that does not exist", () => {
		expect(detectProjectStack(path.join(root, "missing"))).toEqual({
			stack: null,
			style: null,
			evidence: [],
			designSystemPath: null,
		});
	});
});

it("does not read a manifest larger than a manifest", () => {
	const huge = `${"x".repeat(600 * 1024)} compose flutter: <UseMaui>true</UseMaui>`;
	put("App/App.csproj", huge);
	put("mobile/pubspec.yaml", `flutter:\n${huge}`);
	put("android/build.gradle", huge);
	expect(detected().stack).toBeNull();
});
