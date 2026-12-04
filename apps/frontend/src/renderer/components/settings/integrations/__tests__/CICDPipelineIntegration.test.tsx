/**
 * The CI/CD loop settings: the provider choice ("auto" stands for the stored
 * empty value), where each provider's credentials live, the Jenkins
 * connection, and the repair and polling knobs that vanish when disabled.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../../shared/types";
import { pick, selects } from "../../__tests__/select-stub";
import { CICDPipelineIntegration } from "../CICDPipelineIntegration";

vi.mock("../../../ui/select", () => import("../../__tests__/select-stub"));

const update = vi.fn();
const show = (config: Partial<ProjectEnvConfig> | null = {}) =>
	render(
		<CICDPipelineIntegration
			envConfig={config as ProjectEnvConfig | null}
			updateEnvConfig={update}
		/>,
	);
const provider = (container: HTMLElement) => selects(container)[0];

beforeEach(() => update.mockReset());

describe("CICDPipelineIntegration", () => {
	it("renders nothing until the project's configuration is read", () => {
		const { container } = show(null);
		expect(container).toBeEmptyDOMElement();
	});

	it("auto-detects by default and stores auto as an empty provider", () => {
		const { container } = show();
		expect(provider(container)).toHaveAttribute("data-value", "auto");
		expect(screen.getByText(/The first provider with a complete configuration/)).toBeInTheDocument();
		act(() => pick(provider(container), "jenkins"));
		expect(update).toHaveBeenLastCalledWith({ cicdProvider: "jenkins" });
		act(() => pick(provider(container), "auto"));
		expect(update).toHaveBeenLastCalledWith({ cicdProvider: "" });
	});

	it.each([
		["azure", "Azure DevOps"],
		["github", "GitHub"],
		["gitlab", "GitLab"],
		["bitbucket", "Bitbucket"],
	] as const)("sends %s users to the %s section for its tokens", (cicdProvider, section) => {
		show({ cicdProvider });
		expect(
			screen.getByText(`Uses the access tokens from the ${section} integration section. Configure them there first if needed.`),
		).toBeInTheDocument();
		expect(screen.queryByLabelText("Jenkins URL")).not.toBeInTheDocument();
	});

	it("asks for the Jenkins connection, with a token that can be shown", () => {
		show({
			cicdProvider: "jenkins",
			cicdJenkinsUrl: "https://ci.acme.test",
			cicdJenkinsJob: "app",
			cicdJenkinsUser: "bot",
			cicdJenkinsToken: "secret",
		});
		expect(screen.queryByText(/Uses the access tokens/)).not.toBeInTheDocument();
		const fields = [
			["Jenkins URL", "https://ci.acme.test", "cicdJenkinsUrl"],
			["Job (multibranch pipeline)", "app", "cicdJenkinsJob"],
			["User", "bot", "cicdJenkinsUser"],
			["API Token", "secret", "cicdJenkinsToken"],
		] as const;
		for (const [label, value, key] of fields) {
			const field = screen.getByLabelText(label);
			expect(field).toHaveValue(value);
			fireEvent.change(field, { target: { value: `${value}2` } });
			expect(update).toHaveBeenLastCalledWith({ [key]: `${value}2` });
		}
		const token = screen.getByLabelText("API Token");
		expect(token).toHaveAttribute("type", "password");
		fireEvent.click(screen.getByRole("button", { name: "Show the value" }));
		expect(token).toHaveAttribute("type", "text");
		fireEvent.click(screen.getByRole("button", { name: "Hide the value" }));
		expect(token).toHaveAttribute("type", "password");
	});

	it("starts an empty Jenkins connection with empty fields", () => {
		show({ cicdProvider: "jenkins" });
		for (const label of ["Jenkins URL", "Job (multibranch pipeline)", "User", "API Token"]) {
			expect(screen.getByLabelText(label)).toHaveValue("");
		}
	});

	it("repairs red builds by default and polls at the stored interval", () => {
		show({ cicdPollSeconds: 90 });
		const repair = screen.getByRole("switch", { name: "Automatic repair" });
		expect(repair).toBeChecked();
		fireEvent.click(repair);
		expect(update).toHaveBeenLastCalledWith({ cicdAutoFix: false });
		const poll = screen.getByLabelText("Polling interval (seconds)");
		expect(poll).toHaveValue(90);
		fireEvent.change(poll, { target: { value: "30" } });
		expect(update).toHaveBeenLastCalledWith({ cicdPollSeconds: 30 });
		fireEvent.change(poll, { target: { value: "" } });
		expect(update).toHaveBeenLastCalledWith({ cicdPollSeconds: 0 });
	});

	it("shows repair off and no interval when they were turned off or never set", () => {
		show({ cicdAutoFix: false });
		expect(screen.getByRole("switch", { name: "Automatic repair" })).not.toBeChecked();
		expect(screen.getByLabelText("Polling interval (seconds)")).toHaveValue(null);
	});

	it("hides the loop knobs while the loop is disabled", () => {
		show({ cicdProvider: "none" });
		expect(screen.queryByRole("switch", { name: "Automatic repair" })).not.toBeInTheDocument();
		expect(screen.queryByText(/The first provider with a complete configuration/)).not.toBeInTheDocument();
	});
});
