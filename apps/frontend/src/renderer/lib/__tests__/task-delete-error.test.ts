/**
 * The reasons a task was not deleted, in the app's language, with the
 * plural of « tâche » right for one card.
 */

import { afterEach, describe, expect, it } from "vitest";
import { TASK_DELETE_ERRORS } from "../../../shared/constants/task-delete";
import i18n from "../../../shared/i18n";
import { deleteFailureToast, describeDeleteError } from "../task-delete-error";

const t = i18n.t.bind(i18n);

afterEach(async () => {
	await i18n.changeLanguage("en");
});

describe("describeDeleteError", () => {
	it("names each reason the main process sends, in French", async () => {
		await i18n.changeLanguage("fr");
		expect(describeDeleteError(undefined, t)).toBe("aucune raison n'a été donnée.");
		expect(describeDeleteError(TASK_DELETE_ERRORS.notFound, t)).toBe(
			"elle n'est plus dans le projet. Actualisez le tableau.",
		);
		expect(describeDeleteError(TASK_DELETE_ERRORS.stillRunning, t)).toMatch(/^elle tournait/);
		expect(describeDeleteError(`${TASK_DELETE_ERRORS.filesPrefix}/p/spec: EBUSY`, t)).toBe(
			"certains de ses fichiers n'ont pas pu être effacés (/p/spec: EBUSY). Fermez ce qui les utilise, puis supprimez-la à nouveau.",
		);
	});

	it("shows any other reason as it came", () => {
		expect(describeDeleteError("Forbidden by the server", t)).toBe("Forbidden by the server");
	});
});

describe("deleteFailureToast", () => {
	it("says one task, or how many, and why each stayed", async () => {
		await i18n.changeLanguage("fr");
		expect(deleteFailureToast([{ id: "a", title: "Tutu", error: TASK_DELETE_ERRORS.notFound }], t)).toEqual({
			title: "La tâche n'a pas pu être supprimée",
			description: "« Tutu » : elle n'est plus dans le projet. Actualisez le tableau.",
			variant: "destructive",
			className: "whitespace-pre-line",
		});
		const two = deleteFailureToast(
			[
				{ id: "a", title: "A", error: "x" },
				{ id: "b", title: "B" },
			],
			t,
		);
		expect(two.title).toBe("2 tâches n'ont pas pu être supprimées");
		expect(two.description).toBe("« A » : x\n« B » : aucune raison n'a été donnée.");
	});

	it("still has a title when no card was named", () => {
		expect(deleteFailureToast(undefined, t)).toMatchObject({
			title: "The task could not be deleted",
			description: "",
		});
	});
});
