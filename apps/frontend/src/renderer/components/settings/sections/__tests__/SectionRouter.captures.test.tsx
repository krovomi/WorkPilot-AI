/**
 * The project settings route the PR captures section to its form, behind the
 * initialization guard.
 *
 * @vitest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import i18n from "../../../../../shared/i18n";
import type { ProjectEnvConfig } from "../../../../../shared/types";
import { SectionRouter } from "../SectionRouter";

type RouterProps = ComponentProps<typeof SectionRouter>;

beforeEach(async () => {
	await i18n.changeLanguage("en");
});

function route(autoBuildPath?: string) {
	return render(
		<SectionRouter
			{...({} as RouterProps)}
			activeSection="captures"
			project={{ id: "p1", name: "web", path: "/repo", autoBuildPath } as RouterProps["project"]}
			envConfig={{ captures: { mode: "never" } } as ProjectEnvConfig}
			updateEnvConfig={() => undefined}
		/>,
	);
}

describe("SectionRouter, PR captures", () => {
	it("shows the captures form of an initialized project, with its saved mode", () => {
		route(".workpilot");
		expect(screen.getByLabelText(i18n.t("settings:captures.modeLabel"))).toHaveTextContent(
			i18n.t("settings:captures.mode.never"),
		);
	});

	it("keeps the form behind the guard until the project is initialized", () => {
		route();
		expect(screen.queryByLabelText(i18n.t("settings:captures.modeLabel"))).toBeNull();
		expect(screen.getAllByText(i18n.t("settings:captures.title")).length).toBeGreaterThan(0);
	});
});
