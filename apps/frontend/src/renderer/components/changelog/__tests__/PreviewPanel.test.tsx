/**
 * @vitest-environment jsdom
 */
/**
 * The changelog preview: the Markdown it can edit, its rendered view with the
 * project's own images read through the main, the copy and save buttons, and
 * the drop zone for images.
 *
 * Saving to the server is in server-changelog-view.test.tsx.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { TooltipProvider } from "../../ui/tooltip";
import { PreviewPanel } from "../PreviewPanel";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const readLocalImage = vi.fn();

function renderPanel(props: Partial<Parameters<typeof PreviewPanel>[0]> = {}) {
	const handlers = {
		onSave: vi.fn(),
		onCopy: vi.fn(),
		onChangelogEdit: vi.fn(),
		onPaste: vi.fn(),
		onDragOver: vi.fn(),
		onDragLeave: vi.fn(),
		onDrop: vi.fn(),
	};
	const view = render(
		<TooltipProvider>
			<PreviewPanel
				generatedChangelog="## 1.2.0"
				saveSuccess={false}
				copySuccess={false}
				canSave
				isDragOver={false}
				imageError={null}
				textareaRef={createRef()}
				projectPath="/repo/shop"
				{...handlers}
				{...props}
			/>
		</TooltipProvider>,
	);
	return { ...view, ...handlers };
}

const showPreview = () => fireEvent.click(screen.getAllByRole("button", { name: tr("changelog:previewPanel.preview") })[0]);

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(globalThis.electronAPI, { readLocalImage });
});

describe("the Markdown", () => {
	it("is edited in place, with pasted images handed over", () => {
		const { onChangelogEdit, onPaste } = renderPanel();
		expect(screen.getByRole("button", { name: "Markdown" })).toHaveAttribute("aria-pressed", "true");
		const text = screen.getByRole("textbox");
		fireEvent.change(text, { target: { value: "## 1.3.0" } });
		expect(onChangelogEdit).toHaveBeenCalledWith("## 1.3.0");
		fireEvent.paste(text);
		expect(onPaste).toHaveBeenCalled();
	});

	it("invites to generate one when there is none, and offers no copy or save", () => {
		renderPanel({ generatedChangelog: "", canSave: false });
		expect(screen.getByText(tr("changelog:previewPanel.empty"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("changelog:previewPanel.copyShort") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("changelog:previewPanel.saveToFile") })).toBeDisabled();
	});
});

describe("the rendered view", () => {
	it("shows the Markdown and a remote image as it is", async () => {
		renderPanel({ generatedChangelog: "## Shiny\n\n![logo](https://example.com/a.png)" });
		showPreview();
		expect(screen.getByRole("heading", { name: "Shiny" })).toBeInTheDocument();
		expect(await screen.findByAltText("logo")).toHaveAttribute("src", "https://example.com/a.png");
		expect(readLocalImage).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Markdown" }));
		expect(screen.getByRole("textbox")).toBeInTheDocument();
	});

	it("reads a project image through the main, without its leading ./", async () => {
		readLocalImage.mockResolvedValue({ success: true, data: "data:image/png;base64,BB==" });
		renderPanel({ generatedChangelog: "![shot](./.github/assets/shot.png)" });
		showPreview();
		expect(screen.getByText(tr("changelog:previewPanel.loadingImage"))).toBeInTheDocument();
		expect(await screen.findByAltText("shot")).toHaveAttribute("src", "data:image/png;base64,BB==");
		expect(readLocalImage).toHaveBeenCalledWith("/repo/shop", ".github/assets/shot.png");
	});

	it.each([
		["the main refuses it", () => readLocalImage.mockResolvedValue({ success: false, error: "Image not found in this project" })],
		["the answer has no image", () => readLocalImage.mockResolvedValue({ success: true })],
		["the call fails", () => readLocalImage.mockRejectedValue(new Error("ipc down"))],
	])("says an image is not found when %s, in the app's language", async (_case, arrange) => {
		arrange();
		await act(() => i18n.changeLanguage("fr"));
		renderPanel({ generatedChangelog: "![shot](docs/shot.png)" });
		showPreview();
		expect(await screen.findByText(tr("changelog:previewPanel.imageNotFound"))).toBeInTheDocument();
		await act(() => i18n.changeLanguage("en"));
	});

	it("loads no file image without a project", async () => {
		renderPanel({ generatedChangelog: "![shot](docs/shot.png) ![](https://example.com/b.png)", projectPath: undefined });
		showPreview();
		expect(await screen.findByText(tr("changelog:previewPanel.imageNeedsProject"))).toBeInTheDocument();
		expect(readLocalImage).not.toHaveBeenCalled();
	});

	it("reads an image without a source as a project file that is not there", async () => {
		readLocalImage.mockResolvedValue({ success: false });
		renderPanel({ generatedChangelog: '<img alt="x">\n\n![]()' });
		showPreview();
		expect(await screen.findByText(tr("changelog:previewPanel.imageNotFound"))).toBeInTheDocument();
	});
});

describe("copy, save and images dropped", () => {
	it("copies and saves to the file, and says when it is done", () => {
		const { onCopy, onSave, rerender } = renderPanel();
		fireEvent.click(screen.getByRole("button", { name: tr("changelog:previewPanel.copyShort") }));
		fireEvent.click(screen.getByRole("button", { name: tr("changelog:previewPanel.saveToFile") }));
		expect(onCopy).toHaveBeenCalled();
		expect(onSave).toHaveBeenCalled();
		rerender(
			<TooltipProvider>
				<PreviewPanel
					generatedChangelog="## 1.2.0"
					saveSuccess
					copySuccess
					canSave
					isDragOver
					imageError="Only PNG and JPEG"
					textareaRef={createRef()}
					onSave={onSave}
					onCopy={onCopy}
					onChangelogEdit={vi.fn()}
					onPaste={vi.fn()}
					onDragOver={vi.fn()}
					onDragLeave={vi.fn()}
					onDrop={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.getByRole("button", { name: tr("changelog:previewPanel.copied") })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("changelog:previewPanel.saved") })).toBeInTheDocument();
		expect(screen.getByText(tr("changelog:previewPanel.dropImages"))).toBeInTheDocument();
		expect(screen.getByText("Only PNG and JPEG")).toBeInTheDocument();
	});

	it("hands the drag and the drop over", () => {
		const { onDragOver, onDragLeave, onDrop } = renderPanel();
		const zone = screen.getByRole("region", { name: tr("changelog:previewPanel.aria") });
		fireEvent.dragOver(zone);
		fireEvent.dragLeave(zone);
		fireEvent.drop(zone);
		expect(onDragOver).toHaveBeenCalled();
		expect(onDragLeave).toHaveBeenCalled();
		expect(onDrop).toHaveBeenCalled();
	});
});
