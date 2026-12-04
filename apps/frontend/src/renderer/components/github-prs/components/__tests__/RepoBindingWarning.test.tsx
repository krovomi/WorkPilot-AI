/**
 * RepoBindingWarning — above the pull request list, says when the repository
 * listed is not the project's own, and names it by what GitHub answered,
 * else by what the project's settings hold.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RepoBindingWarning } from "../RepoBindingWarning";

describe("RepoBindingWarning", () => {
	it("names the saved repository when GitHub gave no name", () => {
		render(
			<RepoBindingWarning
				binding={{ status: "noRemote", saved: "acme/shop", candidates: [] }}
				repoFullName={null}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"acme/shop may not be this project's repository",
		);
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("still warns, without a name, when neither is known", () => {
		render(
			<RepoBindingWarning
				binding={{ status: "mismatch", saved: null, candidates: [] }}
				repoFullName={null}
			/>,
		);
		expect(screen.getByTestId("pr-repo-binding-mismatch")).toHaveTextContent(
			"is not one of this project's remotes",
		);
	});

	it("shows nothing for an unverifiable or absent repository", () => {
		const { container } = render(
			<RepoBindingWarning
				binding={{ status: "unverified", saved: "1234", candidates: [] }}
				repoFullName="acme/shop"
			/>,
		);
		expect(container).toBeEmptyDOMElement();
	});
});
