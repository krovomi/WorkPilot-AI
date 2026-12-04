/**
 * The language the main process speaks: the OS locale's base language at
 * start, English when Electron cannot say, then whatever the renderer sets.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => ({ locale: "fr-FR" as string | Error }));

vi.mock("electron", () => ({
	app: {
		getLocale: () => {
			if (electron.locale instanceof Error) throw electron.locale;
			return electron.locale;
		},
	},
}));

import { getAppLanguage, initAppLanguage, setAppLanguage } from "../app-language";

beforeEach(() => {
	electron.locale = "fr-FR";
});

describe("the app language", () => {
	it("starts from the OS locale's base language", () => {
		initAppLanguage();
		expect(getAppLanguage()).toBe("fr");
	});

	it("is English when the OS gives no locale, or Electron cannot be asked", () => {
		electron.locale = "";
		initAppLanguage();
		expect(getAppLanguage()).toBe("en");

		setAppLanguage("de");
		electron.locale = "-";
		initAppLanguage();
		expect(getAppLanguage()).toBe("en");

		setAppLanguage("de");
		electron.locale = new Error("app not ready");
		initAppLanguage();
		expect(getAppLanguage()).toBe("en");
	});

	it("follows the language the renderer sets", () => {
		setAppLanguage("es");
		expect(getAppLanguage()).toBe("es");
	});
});
