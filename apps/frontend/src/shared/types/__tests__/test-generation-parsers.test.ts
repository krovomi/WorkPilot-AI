/**
 * The test generation runner answers in snake_case JSON the main process does
 * not control: its destination, library choice and install report are read
 * field by field, anything malformed is dropped, and a missing field takes a
 * stated default instead of crashing the panel.
 */
import { describe, expect, it } from "vitest";
import { parsePackageInstallReport, parseTestDestination, parseTestLibrarySelection } from "../test-generation";

describe("test destination", () => {
	it("is nothing without a directory and a file name", () => {
		for (const input of [null, "x", 3, {}, { directory: "/repo/tests" }, { file_name: "a.test.ts" }, { directory: 1, file_name: 2 }]) {
			expect(parseTestDestination(input)).toBeNull();
		}
	});

	it("reads a full destination, keeping only well-formed candidates", () => {
		expect(
			parseTestDestination({
				directory: "/repo/tests",
				file_name: "user.test.ts",
				path: "/repo/tests/user.test.ts",
				status: "needs_choice",
				reason: "no_source_root",
				project_root: "/repo",
				source_root: "/repo/src",
				language: "typescript",
				test_framework: "vitest",
				candidates: [null, "x", { path: "" }, { path: 3 }, { path: "/repo/tests", kind: "tests_dir", exists: true }, { path: "/repo/src" }],
			}),
		).toEqual({
			directory: "/repo/tests",
			fileName: "user.test.ts",
			path: "/repo/tests/user.test.ts",
			status: "needs_choice",
			reason: "no_source_root",
			projectRoot: "/repo",
			sourceRoot: "/repo/src",
			language: "typescript",
			testFramework: "vitest",
			candidates: [
				{ path: "/repo/tests", kind: "tests_dir", exists: true },
				{ path: "/repo/src", kind: "source_dir", exists: false },
			],
		});
	});

	it("fills in what the runner left out", () => {
		expect(parseTestDestination({ directory: "/repo/tests", file_name: "a_test.go", candidates: "nope" })).toEqual({
			directory: "/repo/tests",
			fileName: "a_test.go",
			path: "/repo/tests/a_test.go",
			status: "resolved",
			reason: "existing_tests_dir",
			projectRoot: "",
			sourceRoot: null,
			candidates: [],
			language: undefined,
			testFramework: undefined,
		});
	});
});

describe("library selection", () => {
	it("is nothing for a non-object", () => {
		expect(parseTestLibrarySelection(null)).toBeNull();
		expect(parseTestLibrarySelection("xunit")).toBeNull();
	});

	it("reads the libraries and the missing packages, dropping entries without an id", () => {
		const selection = parseTestLibrarySelection({
			language: "csharp",
			selected: ["xunit", 3],
			installed: ["xunit"],
			explicit: true,
			install_commands: ["dotnet add package FluentAssertions"],
			libraries: [
				null,
				{ name: "no id" },
				{
					id: "xunit",
					name: "xUnit",
					package: "xunit",
					ecosystem: "nuget",
					language: "csharp",
					category: "framework",
					usage: "[Fact]",
					recommended: true,
					installed: true,
				},
				{ id: "pytest" },
			],
			missing: ["x", { name: "no id" }, { id: "fluent", name: "FluentAssertions", package: "FluentAssertions", ecosystem: "nuget" }, { id: "nsubstitute" }],
		});
		expect(selection).toEqual({
			language: "csharp",
			selected: ["xunit"],
			installed: ["xunit"],
			explicit: true,
			installCommands: ["dotnet add package FluentAssertions"],
			libraries: [
				{ id: "xunit", name: "xUnit", package: "xunit", ecosystem: "nuget", language: "csharp", category: "framework", usage: "[Fact]", recommended: true, installed: true },
				{ id: "pytest", name: "pytest", package: "pytest", ecosystem: "nuget", language: "", category: "framework", usage: "", recommended: false, installed: false },
			],
			missing: [
				{ id: "fluent", name: "FluentAssertions", package: "FluentAssertions", ecosystem: "nuget" },
				{ id: "nsubstitute", name: "nsubstitute", package: "nsubstitute", ecosystem: "nuget" },
			],
		});
	});

	it("starts empty when the runner sends no lists", () => {
		expect(parseTestLibrarySelection({})).toEqual({
			language: "unknown",
			selected: [],
			installed: [],
			explicit: false,
			libraries: [],
			missing: [],
			installCommands: [],
		});
	});
});

describe("install report", () => {
	it("is nothing for a non-object", () => {
		expect(parsePackageInstallReport(undefined)).toBeNull();
	});

	it("reads each step and the commands left to run by hand", () => {
		expect(
			parsePackageInstallReport({
				ok: true,
				installed: ["fluent", 1],
				manual_commands: ["pip install pytest", null],
				reason: "",
				target: "App.Tests.csproj",
				steps: [null, { command: ["dotnet", "add", 7, "package"], ok: true, output: "done" }, { command: "dotnet add" }],
			}),
		).toEqual({
			ok: true,
			installed: ["fluent"],
			manualCommands: ["pip install pytest"],
			reason: "",
			target: "App.Tests.csproj",
			steps: [
				{ command: ["dotnet", "add", "package"], ok: true, output: "done" },
				{ command: [], ok: false, output: "" },
			],
		});
		expect(parsePackageInstallReport({ steps: "x" })).toEqual({ ok: false, installed: [], steps: [], manualCommands: [], reason: "", target: "" });
	});
});
