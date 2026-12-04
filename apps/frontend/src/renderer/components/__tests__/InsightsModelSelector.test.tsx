/**
 * @vitest-environment jsdom
 */
/**
 * The Insights model picker: the profile it shows (balanced when none or the
 * automatic one is set), in the app's language, a preset picked from the menu,
 * and a custom model chosen in its own dialog.
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AGENT_PROFILES } from "../../../shared/constants";
import i18n from "../../../shared/i18n";
import type { InsightsModelConfig } from "../../../shared/types";
import { InsightsModelSelector } from "../InsightsModelSelector";

const h = vi.hoisted(() => ({ modal: null as unknown as { open: boolean; onSave: (c: unknown) => void; onClose: () => void } }));

vi.mock("../CustomModelModal", () => ({
	CustomModelModal: (props: typeof h.modal) => {
		h.modal = props;
		return props.open ? <p>custom dialog</p> : null;
	},
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const preset = (id: string) => tr(`settings:agentProfile.presets.${id}.name`);

afterEach(() => i18n.changeLanguage("en"));

function renderSelector(currentConfig?: InsightsModelConfig, disabled = false) {
	const onConfigChange = vi.fn();
	render(<InsightsModelSelector currentConfig={currentConfig} onConfigChange={onConfigChange} disabled={disabled} />);
	return { onConfigChange, trigger: screen.getByRole("button") };
}

describe("what it shows", () => {
	it.each([
		[undefined, "balanced"],
		[{ profileId: "auto", model: "opus", thinkingLevel: "high" }, "balanced"],
		[{ profileId: "quick", model: "haiku", thinkingLevel: "low" }, "quick"],
		[{ profileId: "complex", model: "opus", thinkingLevel: "high" }, "complex"],
		[{ profileId: "gone", model: "opus", thinkingLevel: "high" }, "balanced"],
	])("shows %o as the profile %s, in French too", async (config, id) => {
		await i18n.changeLanguage("fr");
		const { trigger } = renderSelector(config as InsightsModelConfig | undefined);
		expect(trigger).toHaveTextContent(preset(id));
		expect(trigger).toHaveAttribute("title", tr("settings:insightsModel.trigger", { model: preset(id) }));
	});

	it("shows a custom model by its label, with its thinking level", () => {
		renderSelector({ profileId: "custom", model: "opus", thinkingLevel: "ultrathink" } as InsightsModelConfig);
		expect(screen.getByRole("button")).toHaveTextContent(`+ ${tr("settings:general.thinkingLevels.ultrathink")}`);
		expect(screen.getByRole("button")).not.toHaveTextContent(/^opus \+/);
	});

	it("shows an unknown custom model as written", () => {
		renderSelector({ profileId: "custom", model: "my-model", thinkingLevel: "low" } as unknown as InsightsModelConfig);
		expect(screen.getByRole("button")).toHaveTextContent(`my-model + ${tr("settings:general.thinkingLevels.low")}`);
	});

	it("is disabled when asked", () => {
		expect(renderSelector(undefined, true).trigger).toBeDisabled();
	});
});

describe("picking", () => {
	it("lists every preset but the automatic one and sends the one picked", async () => {
		const user = userEvent.setup();
		const { onConfigChange, trigger } = renderSelector({ profileId: "balanced", model: "sonnet", thinkingLevel: "medium" } as InsightsModelConfig);
		await user.click(trigger);
		const items = screen.getAllByRole("menuitem");
		expect(items).toHaveLength(DEFAULT_AGENT_PROFILES.length);
		expect(screen.queryByText(preset("auto"))).toBeNull();
		const quick = DEFAULT_AGENT_PROFILES.find((p) => p.id === "quick");
		const item = screen.getByRole("menuitem", { name: new RegExp(preset("quick")) });
		expect(item).toHaveTextContent(tr(`settings:general.thinkingLevels.${quick?.thinkingLevel}`));
		await user.click(item);
		expect(onConfigChange).toHaveBeenCalledWith({ profileId: "quick", model: quick?.model, thinkingLevel: quick?.thinkingLevel });
	});

	it("opens the custom dialog, saves what it returns and closes", async () => {
		const user = userEvent.setup();
		const { onConfigChange, trigger } = renderSelector({ profileId: "custom", model: "opus", thinkingLevel: "high" } as InsightsModelConfig);
		await user.click(trigger);
		await user.click(screen.getByRole("menuitem", { name: new RegExp(tr("settings:insightsModel.custom").replace(".", "\\.")) }));
		expect(screen.getByText("custom dialog")).toBeInTheDocument();
		expect(onConfigChange).not.toHaveBeenCalled();
		const custom = { profileId: "custom", model: "haiku", thinkingLevel: "low" };
		act(() => h.modal.onSave(custom));
		expect(onConfigChange).toHaveBeenCalledWith(custom);
		expect(await screen.findByRole("button")).toBeInTheDocument();
		expect(screen.queryByText("custom dialog")).toBeNull();
	});

	it("closes the custom dialog without saving", async () => {
		const user = userEvent.setup();
		const { onConfigChange, trigger } = renderSelector();
		await user.click(trigger);
		await user.click(screen.getByRole("menuitem", { name: new RegExp(tr("settings:insightsModel.customDescription")) }));
		act(() => h.modal.onClose());
		expect(await screen.findByRole("button")).toBeInTheDocument();
		expect(screen.queryByText("custom dialog")).toBeNull();
		expect(onConfigChange).not.toHaveBeenCalled();
	});
});
