/**
 * ForgeRepoWarning — above what a forge page lists, says when the repository
 * it comes from is not the project's own, and names it by what the forge
 * answered, else by what the project's settings hold.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ForgeRepoWarning } from "../ForgeRepoWarning";

describe("ForgeRepoWarning", () => {
	it("names the saved repository when the forge gave no name", () => {
		render(
			<ForgeRepoWarning
				binding={{ status: "noRemote", saved: "acme/shop", candidates: [] }}
				repoName={null}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"acme/shop may not be this project's repository",
		);
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("prefers the forge's own name and says the list is not the remote's", () => {
		render(
			<ForgeRepoWarning
				binding={{ status: "mismatch", saved: "acme/shop", candidates: [] }}
				repoName="Acme/Shop"
			/>,
		);
		const alert = screen.getByTestId("forge-repo-binding-mismatch");
		expect(alert).toHaveTextContent("Acme/Shop is not one of this project's remotes");
		expect(alert).toHaveTextContent("another repository than the project's own remote");
	});

	it("still warns, without a name, when neither is known", () => {
		render(
			<ForgeRepoWarning
				binding={{ status: "mismatch", saved: null, candidates: [] }}
				repoName={undefined}
			/>,
		);
		expect(screen.getByTestId("forge-repo-binding-mismatch")).toHaveTextContent(
			"is not one of this project's remotes",
		);
	});

	it("opens the forge settings from the warning", () => {
		const onOpenSettings = vi.fn();
		render(
			<ForgeRepoWarning
				binding={{ status: "noRemote", saved: "group/app", candidates: [] }}
				repoName="group/app"
				onOpenSettings={onOpenSettings}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /check in the settings/i }));
		expect(onOpenSettings).toHaveBeenCalledTimes(1);
	});

	it.each(["matched", "detected", "unverified", "none"] as const)(
		"shows nothing for a %s repository",
		(status) => {
			const { container } = render(
				<ForgeRepoWarning
					binding={{ status, saved: "acme/shop", candidates: [] }}
					repoName="acme/shop"
				/>,
			);
			expect(container).toBeEmptyDOMElement();
		},
	);

	it("shows nothing before the check answered", () => {
		const { container } = render(<ForgeRepoWarning binding={null} repoName={null} />);
		expect(container).toBeEmptyDOMElement();
	});
});
