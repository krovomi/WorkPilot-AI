/**
 * Tests pour la mise en forme des images Jira rendues par le runner.
 *
 * Le runner télécharge et filtre ; ici, une entrée inattendue coûte une
 * image, jamais l'import, et deux images du même nom ne s'écrasent pas.
 */
import { describe, expect, it } from "vitest";
import { MAX_JIRA_IMAGE_BYTES, MAX_JIRA_IMAGES, toImageAttachments } from "../jira-attachments";

function image(overrides: Record<string, unknown> = {}) {
	return { filename: "error.png", mimeType: "image/png", size: 3, data: "UE5H", ...overrides };
}

describe("toImageAttachments", () => {
	it("préfixe la clé de l'issue et donne un id à chaque image", () => {
		const [first] = toImageAttachments("WP-1", [image()]);
		expect(first).toMatchObject({ filename: "WP-1-error.png", mimeType: "image/png", size: 3, data: "UE5H" });
		expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("ignore ce qui n'est pas une image acceptée", () => {
		const kept = toImageAttachments("WP-1", [
			image({ mimeType: "application/pdf" }),
			image({ filename: "" }),
			image({ data: 42 }),
			image({ size: 0 }),
			image({ size: "beaucoup" }),
			image({ size: MAX_JIRA_IMAGE_BYTES + 1 }),
			null,
			"texte",
			image({ filename: "ok.gif", mimeType: "image/gif" }),
		]);
		expect(kept.map((a) => a.filename)).toEqual(["WP-1-ok.gif"]);
	});

	it("tolère une réponse qui n'est pas une liste", () => {
		expect(toImageAttachments("WP-1", undefined)).toEqual([]);
		expect(toImageAttachments("WP-1", { images: [] })).toEqual([]);
	});

	it("garde au plus dix images", () => {
		const many = Array.from({ length: MAX_JIRA_IMAGES + 3 }, (_, n) => image({ filename: `${n}.png` }));
		expect(toImageAttachments("WP-1", many)).toHaveLength(MAX_JIRA_IMAGES);
	});

	it("ne laisse pas deux pièces jointes du même nom s'écraser, ni un séparateur passer", () => {
		const names = toImageAttachments("WP-1", [
			image(),
			image({ filename: "ERROR.png" }),
			image(),
			image({ filename: "sans-extension" }),
			image({ filename: "sans-extension" }),
			image({ filename: "a/b\\c.png" }),
		]).map((a) => a.filename);
		expect(names).toEqual([
			"WP-1-error.png",
			"WP-1-ERROR-2.png",
			"WP-1-error-3.png",
			"WP-1-sans-extension",
			"WP-1-sans-extension-2",
			"WP-1-a_b_c.png",
		]);
	});
});
