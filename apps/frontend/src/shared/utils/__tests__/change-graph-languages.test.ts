/**
 * Change graph beyond C# and TypeScript: Go (methods declared outside their
 * struct), Rust, Kotlin and Java, Python classes; files named by their role
 * (migration, translations, style); a deleted symbol that lists nothing it
 * held; and the sentences for removed members and long member lists.
 */
import { describe, expect, it } from "vitest";
import enTasks from "../../i18n/locales/en/tasks.json";
import { buildChangeGraph, type ChangeGraphTranslate, type ChangeNode, describeEdge, describeNode, roleOf } from "../change-graph";

const added = (...lines: string[]) => [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n");
const removed = (...lines: string[]) => [`@@ -1,${lines.length} +0,0 @@`, ...lines.map((l) => `-${l}`)].join("\n");

const summary = (nodes: ChangeNode[]) =>
	Object.fromEntries(
		nodes.map((n) => [n.name, { kind: n.kind, status: n.status, members: n.members.map((m) => `${m.change} ${m.kind} ${m.name}`) }]),
	);

function lookup(bundle: Record<string, unknown>, path: string[]): unknown {
	let value: unknown = bundle;
	for (const part of path) value = (value as Record<string, unknown>)?.[part];
	return value;
}

/** A `t` that reads the real English sentences. */
const en: ChangeGraphTranslate = (key, options = {}) => {
	const path = key.replace(/^tasks:/, "").split(".");
	let value = lookup(enTasks as Record<string, unknown>, path);
	if (typeof value !== "string" && typeof options.count === "number") {
		const last = path[path.length - 1];
		value = lookup(enTasks as Record<string, unknown>, [...path.slice(0, -1), `${last}_${options.count === 1 ? "one" : "other"}`]);
	}
	if (typeof value !== "string") throw new Error(`missing key ${key}`);
	return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ""));
};

describe("Go", () => {
	it("puts a method declared outside its struct on the struct, and a function on the file", () => {
		const graph = buildChangeGraph([
			{
				path: "internal/user/user.go",
				status: "added",
				patch: added(
					"package user",
					"type User struct {",
					"\tName string",
					"\tAge int",
					"}",
					"func (u *User) Save() error {",
					"\treturn nil",
					"}",
					"func NewUser() *User {",
					"\treturn &User{}",
					"}",
				),
			},
			{
				path: "internal/user/repo.go",
				status: "modified",
				patch: ["@@ -3,3 +3,4 @@ func (r *Repo) Find(id string) *User {", " \tvar u User", "+\tu.Name = id", " \treturn &u"].join("\n"),
			},
		]);
		expect(summary(graph.nodes)).toMatchObject({
			User: { kind: "struct", status: "added", members: ["added field Name", "added field Age", "added method Save"] },
			"user.go": { kind: "module", members: ["added function NewUser"] },
			Repo: { kind: "struct", status: "modified", members: ["modified method Find"] },
		});
		expect(graph.edges.map((e) => [e.source.split("#")[1], e.relation, e.target.split("#")[1]])).toContainEqual(["Repo", "uses", "User"]);
	});
});

describe("Rust", () => {
	it("reads structs, their fields and methods, enums and free functions", () => {
		const graph = buildChangeGraph([
			{
				path: "src/user.rs",
				status: "added",
				patch: added(
					"pub struct User {",
					"    pub name: String,",
					"}",
					"impl User {",
					"    pub fn save(&self) {}",
					"}",
					"pub enum Role {",
					"    Admin,",
					"}",
					"pub fn helper() {}",
				),
			},
		]);
		expect(summary(graph.nodes)).toMatchObject({
			User: { kind: "struct", members: ["added field name", "added method save"] },
			Role: { kind: "enum" },
			"user.rs": { kind: "module", members: ["added function helper"] },
		});
	});
});

describe("Kotlin and Java", () => {
	it("reads Kotlin constructor properties, properties and methods", () => {
		const graph = buildChangeGraph([
			{
				path: "app/src/main/kotlin/User.kt",
				status: "added",
				patch: added(
					"data class User(val name: String, val age: Int)",
					"class UserService {",
					"    val repo: Repo = Repo()",
					"    fun save(u: User) {}",
					"    override suspend fun <T> load(id: T): User? = null",
					"}",
				),
			},
		]);
		expect(summary(graph.nodes)).toMatchObject({
			User: { kind: "class", members: ["added property name", "added property age"] },
			UserService: { kind: "class", members: ["added property repo", "added method save", "added method load"] },
		});
	});

	it("lists nothing a deleted symbol held", () => {
		const graph = buildChangeGraph([
			{ path: "app/src/main/java/Role.java", status: "deleted", patch: removed("public enum Role {", "    ADMIN,", "}") },
		]);
		expect(summary(graph.nodes)).toEqual({ Role: { kind: "enum", status: "deleted", members: [] } });
		expect(describeNode(graph.nodes[0], en)).toMatch(/\.$/);
	});
});

describe("Python", () => {
	it("reads class attributes, the constructor, self fields and module functions", () => {
		const graph = buildChangeGraph([
			{
				path: "app/models.py",
				status: "modified",
				patch: [
					"@@ -1,2 +1,7 @@",
					" class User:",
					"+    name: str",
					"+    def __init__(self):",
					"+        self.age = 0",
					"+def helper():",
					"+    pass",
					" x = 1",
				].join("\n"),
			},
		]);
		expect(summary(graph.nodes)).toMatchObject({
			User: { kind: "class", members: ["added property name", "added constructor __init__", "added field age"] },
			"models.py": { kind: "module", members: ["added function helper"] },
		});
	});
});

describe("files named by their role", () => {
	it("knows migrations, translations and styles, and skips a file without a path", () => {
		const graph = buildChangeGraph([
			{ path: "db/migrations/0001_init.sql", status: "added", additions: 3 },
			{ path: "src/shared/i18n/locales/fr/tasks.json", status: "modified", additions: 1 },
			{ path: "src/styles/app.css", status: "modified", additions: 2 },
			{ path: "", status: "modified" },
		]);
		expect(graph.nodes.map((n) => [n.name, n.role])).toEqual(
			expect.arrayContaining([
				["0001_init.sql", "migration"],
				["tasks.json", "translations"],
				["app.css", "style"],
			]),
		);
		expect(graph.nodes).toHaveLength(3);
		expect(roleOf("AppTheme", "src/theme/app.scss")).toBe("style");
	});

	it("names a C# file without a readable declaration after its class", () => {
		const graph = buildChangeGraph([
			{ path: "src/App/Thing.cs", status: "modified", patch: "@@ -1,1 +1,1 @@\n-// a\n+// b" },
		]);
		expect(summary(graph.nodes)).toEqual({ Thing: { kind: "class", status: "modified", members: [] } });
	});
});

describe("sentences", () => {
	const node = (members: ChangeNode["members"]): ChangeNode => ({
		id: "a.cs#User",
		name: "User",
		kind: "class",
		layer: "domain",
		status: "modified",
		file: "a.cs",
		additions: 1,
		deletions: 1,
		members,
		subtaskIds: [],
	});

	it("say which members went, and how many more were touched", () => {
		const many = Array.from({ length: 8 }, (_, i) => ({ name: `P${i}`, kind: "property" as const, change: "added" as const }));
		const sentence = describeNode(node([...many, { name: "Old", kind: "method", change: "deleted" }]), en);
		expect(sentence).toContain("Old");
		expect(sentence).toContain("4 other members");
	});

	it("say nothing for a link to a symbol the graph does not hold", () => {
		const nodes = new Map([["a.cs#User", node([])]]);
		expect(describeEdge({ id: "e", source: "a.cs#User", target: "gone", relation: "uses", sharedMembers: [] }, nodes, en)).toBe("");
	});
});

/** A hunk of a modified file, under the header git wrote for it. */
const hunk = (context: string, ...lines: string[]) => [`@@ -1,${lines.length} +1,${lines.length} @@ ${context}`, ...lines].join("\n");

describe("TypeScript symbols", () => {
	it("reads the component, the function and the types a hunk sits in", () => {
		const graph = buildChangeGraph([
			{ path: "src/ui/UserCard.tsx", status: "modified", patch: hunk("export function UserCard() {", " \tconst a = 1;", "+\tconst b = 2;") },
			{ path: "src/lib/util.ts", status: "modified", patch: hunk("export function helper(x: number) {", " \tconst a = 1;", "+\treturn a;") },
			{ path: "src/lib/useUser.ts", status: "added", patch: added("export function useUser() {", "\treturn 1;", "}") },
			{ path: "src/lib/types.ts", status: "modified", patch: hunk("", "+export type { A } from './a';", "+export type Legacy", "+export type Props = {", "+\tname: string;", "+};") },
			{
				path: "src/lib/counter.ts",
				status: "added",
				patch: added("export class Counter {", "\tprivate count = 0;", "\tincrement(): void {", "\t\tconst o = { a: 1, };", "\t}", "\ttotal: number;", "}"),
			},
			{ path: "src/lib/state.ts", status: "added", patch: added("export enum State {", "\tIdle = 'idle',", "}") },
			{ path: "src/ui/Badge.tsx", status: "modified", patch: hunk("", "+export function Badge() {", "+\treturn null;", "+}") },
		]);
		expect(summary(graph.nodes)).toMatchObject({
			UserCard: { kind: "component", status: "modified" },
			"util.ts": { kind: "module", members: ["modified function helper"] },
			useUser: { kind: "hook", status: "added" },
			Props: { kind: "type", members: ["added property name"] },
			Counter: { kind: "class", members: ["added property count", "added method increment", "added property total"] },
			State: { kind: "enum", members: ["added value Idle"] },
			Badge: { kind: "component", status: "added" },
		});
		expect(graph.nodes.map((n) => n.name)).not.toContain("A");
		expect(graph.nodes.map((n) => n.name)).not.toContain("Legacy");
	});
});

describe("C# symbols", () => {
	it("reads the member or the type a hunk sits in, and what changed in it", () => {
		const graph = buildChangeGraph([
			{ path: "src/App/Services/UserService.cs", status: "modified", patch: hunk("public void Save(User u)", " {", "+    _repo.Add(u);", " }") },
			{ path: "src/App/Services/Clock.cs", status: "modified", patch: hunk("public class Clock", "+    private readonly ITime _time;") },
			{ path: "src/App/Domain/Status.cs", status: "modified", patch: hunk("public enum Status", " {", "+    Pending,", " }") },
			{
				path: "src/App/Domain/Person.cs",
				status: "modified",
				patch: hunk(
					"public class Person",
					"-    public string Old { get; set; }",
					"-    public int Age { get; set; }",
					"+    public long Age { get; set; }",
					"\\ No newline at end of file",
					"",
				),
			},
			{ path: "src/App/Domain/Fresh.cs", status: "modified", patch: hunk("", "+public class Fresh", "+{", "+}") },
			{ path: "src/App/Domain/Gone.cs", status: "modified", patch: hunk("", "-public class Gone : Person", "-{", "-    Person p = new Person();", "-}") },
			{ path: "src/App/Domain/Page.cs", status: "added", patch: added("public record Page(List<Dictionary<string, int>> Items, int Total);") },
		]);
		expect(summary(graph.nodes)).toMatchObject({
			UserService: { kind: "class", members: ["modified method Save"] },
			Clock: { members: ["added field _time"] },
			Status: { kind: "enum", members: ["added value Pending"] },
			Person: { status: "modified", members: ["deleted property Old", "modified property Age"] },
			Fresh: { status: "added" },
			Gone: { status: "deleted", members: [] },
			Page: { kind: "record", members: ["added property Items", "added property Total"] },
		});
		// A deleted class points at nothing any more.
		expect(graph.edges.filter((e) => e.source.endsWith("#Gone"))).toEqual([]);
	});

	it("does not take a method returning object for a type, and links a mapper to what it builds", () => {
		const graph = buildChangeGraph([
			{ path: "src/App/Mapping/UserMapper.cs", status: "added", patch: added("public class UserMapper", "{", "    public object Map() => new OrderMapper();", "}") },
			{ path: "src/App/Mapping/OrderMapper.cs", status: "added", patch: added("public class OrderMapper", "{", "}") },
		]);
		expect(summary(graph.nodes)).toEqual({
			UserMapper: { kind: "class", status: "added", members: ["added method Map"] },
			OrderMapper: { kind: "class", status: "added", members: [] },
		});
		expect(graph.edges.map((e) => e.relation)).toEqual(["maps"]);
	});
});

describe("Python and Go, more", () => {
	it("leaves the class at a statement back in column 0, without blaming the last member", () => {
		const graph = buildChangeGraph([
			{ path: "app/user.py", status: "added", patch: added("class User:", "    name: str", "CONSTANT = 1") },
			{ path: "app/orphan.py", status: "modified", patch: hunk("", "+    name: str") },
			{ path: "tests/test_user.py", status: "added", patch: added("def test_user():", "    assert True") },
		]);
		expect(summary(graph.nodes)).toMatchObject({
			User: { members: ["added property name"] },
			"user.py": { members: [] },
			"orphan.py": { members: [] },
			"test_user.py": { members: ["added function test_user"] },
		});
		expect(graph.nodes.find((n) => n.name === "test_user.py")?.role).toBe("test");
	});

	it("keeps one struct when its method comes before its declaration", () => {
		const graph = buildChangeGraph([
			{ path: "pkg/a.go", status: "added", patch: added("func (u *User) Save() {}", "type User struct {", "\tName string", "}") },
		]);
		expect(summary(graph.nodes)).toEqual({
			User: { kind: "struct", status: "added", members: ["added method Save", "added field Name"] },
		});
	});
});
