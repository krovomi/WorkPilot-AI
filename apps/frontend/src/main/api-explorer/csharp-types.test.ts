/**
 * C# types turned into JSON Schema from source: generic DTOs and their
 * arguments, nullable and array forms, collections and dictionaries, records'
 * positional members, `[Required]` and `[JsonPropertyName]`, and the
 * declarations the index must not read.
 */
import { describe, expect, it } from "vitest";
import {
	indexTypeDeclarations,
	isSimpleType,
	jsonPropertyName,
	parseParameterDeclaration,
	parseTypeName,
	SchemaFactory,
} from "./csharp-types";

const SOURCE = `
namespace Shop;

// class Commented { }
/// <summary>A page of results.</summary>
public class Page<TItem, TCursor> where TItem : class
{
    public List<TItem> Items { get; set; }
    public TCursor? Next { get; init; }
}

public record Money(decimal Amount, [property: JsonPropertyName("cur")] string Currency = "EUR", int);

public class Order
{
    [Required]
    public string Reference { get; set; }
    [JsonPropertyName("")]
    public byte[] Signature { get; set; }
    public int?[]? Scores { get; set; }
    public Nullable<int> Quantity { get; set; }
    public Dictionary<string, Money> Prices { get; set; }
    public Status State { get; set; }
}

public enum Status { Draft, Paid }
public class Order { public int Duplicate { get; set; } }
`;

describe("indexTypeDeclarations", () => {
	const types = indexTypeDeclarations([SOURCE]);

	it("indexes each declared type once, with its type parameters, and skips commented ones", () => {
		expect(types.get("Page")?.typeParameters).toEqual(["TItem", "TCursor"]);
		expect(types.has("Commented")).toBe(false);
		expect(types.get("Order")?.body).toContain("Reference");
	});

	it("tells URL-bound types from body types", () => {
		expect(isSimpleType("Nullable<int>", types)).toBe(true);
		expect(isSimpleType("int[]", types)).toBe(true);
		expect(isSimpleType("List<Guid>", types)).toBe(true);
		expect(isSimpleType("IEnumerable", types)).toBe(true);
		expect(isSimpleType("Status", types)).toBe(true);
		expect(isSimpleType("Order[]", types)).toBe(false);
	});
});

describe("SchemaFactory", () => {
	it("names a generic DTO after its arguments and substitutes them in its members", () => {
		const factory = new SchemaFactory(indexTypeDeclarations([SOURCE]));
		expect(factory.fromType("Page<Order, Money>")).toEqual({ $ref: "#/components/schemas/PageOfOrderAndMoney" });
		expect(factory.schemas.PageOfOrderAndMoney).toEqual({
			type: "object",
			properties: {
				items: { type: "array", items: { $ref: "#/components/schemas/Order" } },
				next: { $ref: "#/components/schemas/Money" },
			},
		});
	});

	it("reads arrays, bytes, nullables, dictionaries, enums, [Required] and [JsonPropertyName]", () => {
		const factory = new SchemaFactory(indexTypeDeclarations([SOURCE]));
		factory.fromType("Order");
		const order = factory.schemas.Order as { properties: Record<string, unknown>; required?: string[] };
		expect(order.required).toEqual(["reference"]);
		expect(order.properties.signature).toEqual({ type: "string", format: "byte" });
		// A nullable array of nullable items: once read as the array itself, forever.
		expect(order.properties.scores).toEqual({ type: "array", items: { type: "integer", format: "int32" } });
		expect(factory.fromType("string[]?")).toEqual({ type: "array", items: { type: "string" } });
		expect(order.properties.quantity).toEqual({ type: "integer", format: "int32", nullable: true });
		expect(order.properties.prices).toEqual({ type: "object", additionalProperties: { $ref: "#/components/schemas/Money" } });
		expect(factory.schemas.Status).toEqual({ type: "string", enum: ["Draft", "Paid"] });
		expect(factory.schemas.Money).toEqual({
			type: "object",
			properties: { amount: { type: "number", format: "double" }, cur: { type: "string" } },
			required: ["amount"],
		});
	});
});

describe("the parts of a declaration", () => {
	it("parses a parameter, and refuses one without a type", () => {
		expect(parseParameterDeclaration('[FromQuery] string? filter = "all"')).toEqual({
			name: "filter",
			type: "string?",
			attributes: ["FromQuery"],
			hasDefault: true,
		});
		expect(parseParameterDeclaration("filter")).toBeNull();
		expect(parseParameterDeclaration(" ")).toBeNull();
	});

	it("names a member as System.Text.Json does", () => {
		expect(jsonPropertyName("ID", [])).toBe("ID");
		expect(jsonPropertyName("", [])).toBe("");
		expect(jsonPropertyName("Name", ['JsonPropertyName("full_name")'])).toBe("full_name");
		expect(jsonPropertyName("Name", ["Required", 'JsonPropertyName("")'])).toBe("name");
	});

	it("reads nullable arrays of nullable elements", () => {
		expect(parseTypeName("int?[]?")).toEqual({ name: "int", genericArguments: [], isNullable: true, isArray: true });
	});
});
