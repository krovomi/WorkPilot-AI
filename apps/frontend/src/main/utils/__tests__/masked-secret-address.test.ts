/**
 * `secretKeptForNewAddress`: a secret kept as stored goes back to the
 * address it was saved for only.
 */
import { describe, expect, it } from "vitest";
import { secretKeptForNewAddress } from "../masked-secret";

const PAIRS = [
	{ secret: "T", endpoint: "U" },
	{ secret: "G", endpoint: "H", defaultEndpoint: "https://gitlab.com" },
];

describe("secretKeptForNewAddress", () => {
	it("names a kept secret whose address changes or is cleared", () => {
		expect(secretKeptForNewAddress(PAIRS, { T: "x", U: "https://a" }, { T: "x", U: "https://b" })).toBe("T");
		expect(secretKeptForNewAddress(PAIRS, { T: "x", U: "https://a" }, { T: "x" })).toBe("T");
		expect(secretKeptForNewAddress(PAIRS, { G: "x" }, { G: "x", H: "https://gitlab.example.org" })).toBe("G");
		expect(secretKeptForNewAddress(PAIRS, { G: "x", H: "https://self.example" }, { G: "x" })).toBe("G");
	});

	it("lets a new secret, a cleared one, an unbound one or the same address through", () => {
		expect(secretKeptForNewAddress(PAIRS, { T: "x", U: "https://a" }, { T: "y", U: "https://b" })).toBeNull();
		expect(secretKeptForNewAddress(PAIRS, { T: "x", U: "https://a" }, { T: "", U: "https://b" })).toBeNull();
		expect(secretKeptForNewAddress(PAIRS, { T: "x" }, { T: "x", U: "https://b" })).toBeNull();
		expect(secretKeptForNewAddress(PAIRS, {}, { U: "https://b" })).toBeNull();
		expect(secretKeptForNewAddress(PAIRS, { T: "x", U: "https://a/" }, { T: "x", U: " HTTPS://A " })).toBeNull();
		expect(secretKeptForNewAddress(PAIRS, { G: "x" }, { G: "x", H: "https://gitlab.com/" })).toBeNull();
	});
});
