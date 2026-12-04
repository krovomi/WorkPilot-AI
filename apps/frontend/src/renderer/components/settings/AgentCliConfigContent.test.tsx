/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentCliConfigContent } from "./AgentCliConfigContent";

vi.mock("react-i18next", () => {
	const t = (key: string, options?: Record<string, unknown>) =>
		options ? `${key} ${JSON.stringify(options)}` : key;
	return { useTranslation: () => ({ t }) };
});
const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/hooks/useProviderModelCatalog", () => ({
	refreshProviderModelCatalog: vi.fn(),
}));
vi.mock("../ui/dialog", () => {
	const Part = ({ children }: { children: ReactNode }) => <div>{children}</div>;
	return {
		DialogTitle: Part,
		DialogDescription: Part,
		DialogHeader: Part,
		DialogFooter: Part,
	};
});
const authTerminalProps = vi.fn();
vi.mock("./AuthTerminal", () => ({
	AuthTerminal: (props: Record<string, unknown>) => {
		authTerminalProps(props);
		return <div>terminal</div>;
	},
}));

const KEY = "sections.accounts.providerConfig.agentCli";
const installError = () => document.querySelector("p.whitespace-pre-wrap")?.textContent;

async function renderContent(overrides: Record<string, unknown> = {}) {
	const props = {
		tool: "opencode" as const,
		providerName: "OpenCode",
		onActivate: vi.fn(),
		onClose: vi.fn(),
		...overrides,
	};
	await act(async () => {
		render(<AgentCliConfigContent {...props} />);
	});
	return props;
}

beforeEach(() => {
	vi.clearAllMocks();
});
afterEach(() => vi.unstubAllGlobals());

describe("AgentCliConfigContent", () => {
	it("shows the installed version and offers the CLI's own login command", async () => {
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi
				.fn()
				.mockResolvedValue({ tool: "opencode", installed: true, version: "1.19.5" }),
		});
		await renderContent();
		expect(screen.getByTestId("agent-cli-status").textContent).toContain(
			'"version":"1.19.5"',
		);
		expect(screen.getByText("opencode auth login")).toBeTruthy();
		fireEvent.click(screen.getByText(`${KEY}.openTerminal`));
		expect(authTerminalProps).toHaveBeenCalledWith(
			expect.objectContaining({ loginCommand: "opencode auth login" }),
		);
	});

	it("activates the CLI as the default provider and closes", async () => {
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi.fn().mockResolvedValue({ tool: "pi", installed: true }),
		});
		const props = await renderContent({ tool: "pi", providerName: "pi" });
		await act(async () => {
			fireEvent.click(screen.getByText(`${KEY}.activate`));
		});
		expect(props.onActivate).toHaveBeenCalledWith("pi");
		expect(props.onClose).toHaveBeenCalled();
		expect(toast).toHaveBeenCalled();
	});

	it("offers to install a missing CLI and keeps sign-in and activation disabled", async () => {
		const installAgentCli = vi.fn().mockResolvedValue({
			tool: "gemini-cli",
			success: true,
			status: { tool: "gemini-cli", installed: true, version: "0.9.0" },
		});
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi
				.fn()
				.mockResolvedValue({ tool: "gemini-cli", installed: false }),
			installAgentCli,
		});
		await renderContent({ tool: "gemini-cli", providerName: "Gemini CLI" });
		expect(screen.getByTestId("agent-cli-status").textContent).toContain(
			'"executable":"gemini"',
		);
		expect(
			(screen.getByText(`${KEY}.activate`) as HTMLButtonElement).disabled,
		).toBe(true);
		expect(
			(screen.getByText(`${KEY}.openTerminal`).closest("button") as HTMLButtonElement)
				.disabled,
		).toBe(true);
		await act(async () => {
			fireEvent.click(screen.getByText(`${KEY}.install {"name":"Gemini CLI"}`));
		});
		expect(installAgentCli).toHaveBeenCalledWith("gemini-cli");
		expect(
			(screen.getByText(`${KEY}.activate`) as HTMLButtonElement).disabled,
		).toBe(false);
	});

	it("shows why an install failed", async () => {
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi
				.fn()
				.mockResolvedValue({ tool: "antigravity", installed: false }),
			installAgentCli: vi.fn().mockResolvedValue({
				tool: "antigravity",
				success: false,
				error: "node_required",
			}),
		});
		await renderContent({ tool: "antigravity", providerName: "Google Antigravity" });
		await act(async () => {
			fireEvent.click(
				screen.getByText(`${KEY}.install {"name":"Google Antigravity"}`),
			);
		});
		expect(
			screen.getByText(
				'navigation:agentCli.install.error.node_required {"name":"Google Antigravity"}',
			),
		).toBeTruthy();
	});

	it("says it is checking until the CLI answers, then that it is installed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi.fn(() => new Promise((resolve) => (answer = resolve))),
		});
		await renderContent();
		expect(screen.getByTestId("agent-cli-status").textContent).toBe(`${KEY}.checking`);
		await act(async () => answer({ tool: "opencode", installed: true }));
		expect(screen.getByTestId("agent-cli-status").textContent).toBe(`${KEY}.installed`);
	});

	it("counts a CLI it cannot check as missing, with nothing to install it", async () => {
		vi.stubGlobal("electronAPI", {});
		await renderContent();
		expect(screen.getByTestId("agent-cli-status").textContent).toContain(`${KEY}.notInstalled`);
		expect(screen.queryByText(`${KEY}.install {"name":"OpenCode"}`)).toBeNull();
	});

	it("counts a check that throws as missing, and checks again on demand", async () => {
		const checkAgentCli = vi
			.fn()
			.mockRejectedValueOnce(new Error("spawn failed"))
			.mockRejectedValueOnce("odd")
			.mockResolvedValueOnce({ tool: "opencode", installed: true, version: "2.0.0" });
		vi.stubGlobal("electronAPI", { checkAgentCli });
		await renderContent();
		expect(screen.getByTestId("agent-cli-status").textContent).toContain(`${KEY}.notInstalled`);
		await act(async () => fireEvent.click(screen.getByText(`${KEY}.recheck`)));
		expect(screen.getByTestId("agent-cli-status").textContent).toContain(`${KEY}.notInstalled`);
		await act(async () => fireEvent.click(screen.getByText(`${KEY}.recheck`)));
		expect(screen.getByTestId("agent-cli-status").textContent).toContain('"version":"2.0.0"');
		expect(checkAgentCli).toHaveBeenCalledTimes(3);
	});

	it("shows why an install threw, and checks the CLI again since nothing was reported", async () => {
		const checkAgentCli = vi.fn().mockResolvedValue({ tool: "opencode", installed: false });
		const installAgentCli = vi
			.fn()
			.mockRejectedValueOnce(new Error("EACCES"))
			.mockResolvedValueOnce({ tool: "opencode", success: false });
		vi.stubGlobal("electronAPI", { checkAgentCli, installAgentCli });
		await renderContent();
		const install = () => screen.getByText(`${KEY}.install {"name":"OpenCode"}`);
		await act(async () => fireEvent.click(install()));
		const failed = 'navigation:agentCli.install.error.failed {"name":"OpenCode"}';
		expect(installError()).toBe(`${failed}\nEACCES`);
		expect(checkAgentCli).toHaveBeenCalledTimes(2);
		await act(async () => fireEvent.click(install()));
		expect(installError()).toBe(failed);
		expect(checkAgentCli).toHaveBeenCalledTimes(3);
	});

	it("reports a thrown non-error install refusal as its text", async () => {
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi.fn().mockResolvedValue({ tool: "opencode", installed: false }),
			installAgentCli: vi.fn().mockRejectedValue("no network"),
		});
		await renderContent();
		await act(async () => fireEvent.click(screen.getByText(`${KEY}.install {"name":"OpenCode"}`)));
		expect(installError()).toBe('navigation:agentCli.install.error.failed {"name":"OpenCode"}\nno network');
	});

	it("closes the sign-in terminal and checks the CLI again", async () => {
		const checkAgentCli = vi.fn().mockResolvedValue({ tool: "opencode", installed: true });
		vi.stubGlobal("electronAPI", { checkAgentCli });
		await renderContent();
		fireEvent.click(screen.getByText(`${KEY}.openTerminal`));
		expect(screen.getByText("terminal")).toBeTruthy();
		await act(async () => fireEvent.click(screen.getByText(`${KEY}.closeTerminal`)));
		expect(screen.queryByText("terminal")).toBeNull();
		expect(checkAgentCli).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByText(`${KEY}.openTerminal`));
		const [last] = authTerminalProps.mock.lastCall as [{ onClose: () => void }];
		await act(async () => last.onClose());
		expect(screen.queryByText("terminal")).toBeNull();
	});

	it("opens the CLI's documentation", async () => {
		const openExternal = vi.fn();
		vi.stubGlobal("electronAPI", {
			checkAgentCli: vi.fn().mockResolvedValue({ tool: "opencode", installed: true }),
			openExternal,
		});
		await renderContent();
		fireEvent.click(screen.getByText(`${KEY}.docs`));
		expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//));
	});
});

