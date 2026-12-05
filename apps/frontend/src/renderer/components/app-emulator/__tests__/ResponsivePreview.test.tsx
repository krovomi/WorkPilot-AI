/**
 * @vitest-environment jsdom
 */
/**
 * The emulator preview on a fake `<webview>`: the address it opens (a restored
 * one, the task route, another server), navigation through the bar and the
 * history buttons on either Electron API, what it says while loading and when a
 * page fails, the alternative routes it then offers, the screen formats, the
 * capture and the element picker.
 *
 * The device matrix has its own test (DeviceMatrix.test.tsx).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useDeviceMatrixStore } from "../../../stores/device-matrix-store";
import { ResponsivePreview } from "../ResponsivePreview";

vi.mock("../DeviceMatrix", async (importOriginal) => ({
	...(await importOriginal<typeof import("../DeviceMatrix")>()),
	DeviceMatrix: ({ auto, currentUrl }: { auto: boolean; currentUrl: string }) => <p>{`matrix auto=${auto} on ${currentUrl}`}</p>,
}));

const SERVER = "http://localhost:5173";
const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`appEmulator:${key}`, options);

type FakeView = HTMLElement & Record<string, unknown>;
const webview = () => document.querySelector("webview") as FakeView;

function emit(type: string, details: Record<string, unknown> = {}) {
	act(() => {
		webview().dispatchEvent(Object.assign(new Event(type), details));
	});
}

function renderPreview(props: Partial<Parameters<typeof ResponsivePreview>[0]> = {}) {
	const onNavigate = vi.fn();
	const view = render(<ResponsivePreview url={SERVER} refreshKey={0} onNavigate={onNavigate} {...props} />);
	const rerender = (next: Partial<Parameters<typeof ResponsivePreview>[0]>) =>
		view.rerender(<ResponsivePreview url={SERVER} refreshKey={0} onNavigate={onNavigate} {...props} {...next} />);
	return { ...view, onNavigate, rerender };
}

const address = () => screen.getByRole("textbox", { name: tr("preview.address") }) as HTMLInputElement;
const button = (key: string, options?: Record<string, unknown>) => screen.getByRole("button", { name: tr(key, options) });

beforeEach(() => {
	useDeviceMatrixStore.setState({ autoCaptured: [] });
});
afterEach(() => vi.useRealTimers());

describe("the address it opens", () => {
	it("opens the task route, and follows a new one until a page is chosen", () => {
		const { rerender, onNavigate } = renderPreview({ landingPath: "/cart" });
		expect(webview().getAttribute("src")).toBe(`${SERVER}/cart`);
		expect(onNavigate).toHaveBeenLastCalledWith(`${SERVER}/cart`, false);
		expect(button("preview.home")).toHaveAttribute("title", tr("preview.homeFeature", { path: "/cart" }));
		rerender({ landingPath: "/orders" });
		expect(webview().getAttribute("src")).toBe(`${SERVER}/orders`);
		fireEvent.change(address(), { target: { value: "/admin" } });
		fireEvent.keyDown(address(), { key: "Enter" });
		expect(onNavigate).toHaveBeenLastCalledWith(`${SERVER}/admin`, true);
		// A page the person chose wins over the next task route.
		rerender({ landingPath: "/later" });
		expect(address().value).toBe(`${SERVER}/admin`);
	});

	it("reopens a restored page, until the server changes", () => {
		const { rerender } = renderPreview({ restoredUrl: `${SERVER}/kept`, landingPath: "/cart" });
		expect(webview().getAttribute("src")).toBe(`${SERVER}/kept`);
		rerender({ landingPath: "/orders" });
		expect(address().value).toBe(`${SERVER}/kept`);
		rerender({ url: "http://localhost:4000", landingPath: "/orders" });
		expect(address().value).toBe("http://localhost:4000/orders");
	});

	it("opens the server when the restored address cannot be browsed", () => {
		renderPreview({ restoredUrl: "chrome-error://chromewebdata/" });
		expect(webview().getAttribute("src")).toBe(SERVER);
	});

	it("opens the device matrix by itself once per review", () => {
		renderPreview({ autoMatrixKey: "task-1" });
		expect(screen.getByText(`matrix auto=true on ${SERVER}`)).toBeInTheDocument();
		expect(useDeviceMatrixStore.getState().autoCaptured).toContain("task-1");
	});
});

describe("navigating", () => {
	it("loads through loadURL when the webview has it, and keeps quiet when it fails", async () => {
		renderPreview();
		const loadURL = vi.fn().mockRejectedValue(new Error("aborted"));
		webview().loadURL = loadURL;
		fireEvent.change(address(), { target: { value: "localhost:5000/docs" } });
		fireEvent.click(screen.getByRole("button", { name: tr("preview.go") }));
		expect(loadURL).toHaveBeenCalledWith("http://localhost:5000/docs");
		// The node and its history stay: src is the first load only.
		expect(webview().getAttribute("src")).toBe(SERVER);
		await act(() => Promise.resolve());
		fireEvent.click(button("preview.home"));
		expect(loadURL).toHaveBeenLastCalledWith(SERVER);
	});

	it("falls back on src without loadURL, and reloads the page shown", () => {
		const { rerender } = renderPreview();
		fireEvent.change(address(), { target: { value: "/swagger" } });
		fireEvent.keyDown(address(), { key: "Enter" });
		expect(webview().getAttribute("src")).toBe(`${SERVER}/swagger`);
		webview().setAttribute("src", "about:blank");
		fireEvent.click(button("preview.reload"));
		expect(webview().getAttribute("src")).toBe(`${SERVER}/swagger`);
		webview().setAttribute("src", "about:blank");
		rerender({ refreshKey: 1 });
		expect(webview().getAttribute("src")).toBe(`${SERVER}/swagger`);
	});

	it("refuses an address it cannot open, and Escape puts the current one back", () => {
		renderPreview();
		fireEvent.change(address(), { target: { value: "javascript:alert(1)" } });
		fireEvent.keyDown(address(), { key: "Enter" });
		expect(screen.getByRole("alert")).toHaveTextContent(tr("preview.addressInvalid"));
		fireEvent.keyDown(address(), { key: "Escape" });
		expect(address().value).toBe(SERVER);
		fireEvent.keyDown(address(), { key: "a" });
		expect(address().value).toBe(SERVER);
	});

	it("uses navigationHistory when the webview has it", () => {
		renderPreview();
		const history = { canGoBack: () => true, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
		webview().navigationHistory = history;
		emit("did-stop-loading");
		expect(button("preview.back")).toBeEnabled();
		expect(button("preview.forward")).toBeDisabled();
		fireEvent.click(button("preview.back"));
		expect(history.goBack).toHaveBeenCalled();
	});

	it("uses the older methods otherwise, and nothing when there is neither", () => {
		renderPreview();
		emit("did-stop-loading");
		expect(button("preview.back")).toBeDisabled();
		const legacy = { canGoBack: () => false, canGoForward: () => true, goForward: vi.fn() };
		Object.assign(webview(), legacy);
		emit("did-stop-loading");
		expect(button("preview.forward")).toBeEnabled();
		fireEvent.click(button("preview.forward"));
		expect(legacy.goForward).toHaveBeenCalled();
	});

	it("follows the page to another browsable address, not to an error page", () => {
		const { onNavigate } = renderPreview();
		emit("did-navigate-in-page", { url: "chrome-error://chromewebdata/" });
		expect(address().value).toBe(SERVER);
		// The first load only confirms the address asked for.
		emit("did-navigate", { url: `${SERVER}/`, httpResponseCode: 200 });
		expect(onNavigate).toHaveBeenLastCalledWith(SERVER, false);
		emit("did-navigate-in-page", { url: `${SERVER}/#/cart` });
		expect(address().value).toBe(`${SERVER}/#/cart`);
		expect(onNavigate).toHaveBeenLastCalledWith(`${SERVER}/#/cart`, true);
	});
});

describe("loading and failures", () => {
	it("says it is loading, then gives up after 30 seconds", () => {
		vi.useFakeTimers();
		renderPreview();
		expect(screen.getByRole("status")).toHaveTextContent(tr("preview.loading"));
		emit("did-start-loading");
		act(() => vi.advanceTimersByTime(30_000));
		expect(screen.queryByRole("status")).toBeNull();
		expect(screen.getByRole("alert")).toHaveTextContent(tr("preview.timeout"));
	});

	it.each([
		[404, "preview.notFound"],
		[500, "preview.httpError"],
	])("explains an HTTP %i", (code, key) => {
		renderPreview();
		emit("did-navigate", { url: SERVER, httpResponseCode: code });
		expect(screen.getByRole("alert")).toHaveTextContent(tr(key, { code }));
		emit("did-navigate", { url: SERVER, httpResponseCode: 200 });
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps loading on a response code it cannot read", () => {
		renderPreview();
		emit("did-navigate", { url: SERVER, httpResponseCode: 0 });
		expect(screen.getByRole("status")).toBeInTheDocument();
	});

	it("reports a failed load of the page, but not an aborted one or a frame's", () => {
		renderPreview();
		emit("did-fail-load", { errorCode: -3, isMainFrame: true });
		emit("did-fail-load", { errorCode: -105, isMainFrame: false });
		expect(screen.queryByRole("alert")).toBeNull();
		emit("did-fail-load", { errorCode: -105, errorDescription: "ERR_NAME_NOT_RESOLVED", isMainFrame: true });
		expect(screen.getByRole("alert")).toHaveTextContent(`${tr("preview.failed")} ERR_NAME_NOT_RESOLVED`);
		emit("did-fail-load", { errorCode: -102, isMainFrame: true });
		expect(screen.getByRole("alert")).toHaveTextContent("-102");
	});

	it("says when the page's renderer stopped, retries, and offers the task's other routes", () => {
		renderPreview({
			landingPath: "/cart",
			candidates: [
				{ path: "/cart", source: "route-declaration" },
				{ path: "/swagger", source: "api-docs" },
			],
		});
		emit("render-process-gone");
		const alert = screen.getByRole("alert");
		expect(alert).toHaveTextContent(tr("preview.crashed"));
		expect(alert).toHaveTextContent(`${SERVER}/cart`);
		// The route shown is not offered again.
		expect(screen.queryByRole("button", { name: new RegExp(tr("preview.routeSource.declared")) })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: new RegExp(tr("preview.routeSource.apiDocs")) }));
		expect(address().value).toBe(`${SERVER}/swagger`);
		expect(screen.queryByRole("alert")).toBeNull();
		emit("render-process-gone");
		fireEvent.click(screen.getByRole("button", { name: tr("actions.retry") }));
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("the screen format", () => {
	const formatSelect = () => screen.getByRole("combobox", { name: tr("preview.format") });

	it("fills the space by default, and sizes and zooms a device", () => {
		renderPreview();
		expect(webview().style.width).toBe("100%");
		expect(screen.queryByRole("spinbutton")).toBeNull();
		fireEvent.change(formatSelect(), { target: { value: "tablet" } });
		expect(webview().style.width).toBe("768px");
		expect(webview().style.height).toBe("1024px");
		expect(screen.getByRole("option", { name: `${tr("preview.breakpoint", { width: 640 })} — 640 × 900` })).toBeInTheDocument();
		fireEvent.change(screen.getByRole("combobox", { name: tr("preview.zoom") }), { target: { value: "0.5" } });
		expect(webview().style.transform).toBe("scale(0.5)");
		expect(webview().parentElement).toHaveStyle({ width: "384px", height: "512px" });
		fireEvent.click(screen.getByRole("button", { name: tr("preview.rotate") }));
		expect(webview().style.width).toBe("1024px");
		expect(formatSelect()).toHaveValue("custom");
		fireEvent.change(formatSelect(), { target: { value: "custom" } });
		expect(webview().style.width).toBe("1024px");
	});

	it("takes a typed size within bounds, and keeps the last one for an empty field", () => {
		renderPreview();
		fireEvent.change(formatSelect(), { target: { value: "phone" } });
		const width = screen.getByRole("spinbutton", { name: tr("preview.width") });
		fireEvent.change(width, { target: { value: "100" } });
		fireEvent.keyDown(width, { key: "Enter" });
		fireEvent.blur(width);
		expect(webview().style.width).toBe("240px");
		expect(width).toHaveValue(240);
		fireEvent.change(width, { target: { value: "5000.4" } });
		fireEvent.blur(width);
		expect(webview().style.width).toBe("3840px");
		fireEvent.change(width, { target: { value: " " } });
		fireEvent.blur(width);
		expect(width).toHaveValue(3840);
		const height = screen.getByRole("spinbutton", { name: tr("preview.height") });
		fireEvent.change(height, { target: { value: "700" } });
		fireEvent.keyDown(height, { key: "Tab" });
		fireEvent.blur(height);
		expect(webview().style.height).toBe("700px");
	});

	it("moves the keyboard focus out of a size on Enter", () => {
		renderPreview();
		fireEvent.change(formatSelect(), { target: { value: "phone" } });
		const width = screen.getByRole("spinbutton", { name: tr("preview.width") });
		width.focus();
		fireEvent.change(width, { target: { value: "500" } });
		fireEvent.keyDown(width, { key: "Enter" });
		expect(document.activeElement).not.toBe(width);
		expect(webview().style.width).toBe("500px");
	});
});

describe("capture and pointing", () => {
	it("offers neither without their callbacks", () => {
		renderPreview();
		expect(screen.queryByRole("button", { name: tr("preview.capture") })).toBeNull();
		expect(screen.queryByRole("button", { name: tr("preview.point.start") })).toBeNull();
	});

	it("keeps the page shown with its address, and nothing when the page has no image yet", async () => {
		const onCapture = vi.fn();
		const { rerender } = renderPreview({ onCapture, landingPath: "/cart" });
		fireEvent.click(button("preview.capture"));
		expect(onCapture).not.toHaveBeenCalled();
		webview().capturePage = vi.fn().mockResolvedValueOnce({ toDataURL: () => "data:image/png;base64,AA==" }).mockRejectedValueOnce(new Error("not ready"));
		fireEvent.click(button("preview.capture"));
		await act(() => Promise.resolve());
		expect(onCapture).toHaveBeenCalledWith("data:image/png;base64,AA==", `${SERVER}/cart`);
		fireEvent.click(button("preview.capture"));
		await act(() => Promise.resolve());
		expect(onCapture).toHaveBeenCalledTimes(1);
		rerender({ onCapture, landingPath: "/cart", capturing: true });
		expect(button("preview.capture")).toBeDisabled();
	});

	it("hands the webview's id to the picker, and cancels it while pointing", () => {
		const onPoint = vi.fn();
		const onCancelPoint = vi.fn();
		const { rerender } = renderPreview({ onPoint, onCancelPoint });
		fireEvent.click(button("preview.point.start"));
		webview().getWebContentsId = () => {
			throw new Error("not attached");
		};
		fireEvent.click(button("preview.point.start"));
		expect(onPoint).not.toHaveBeenCalled();
		webview().getWebContentsId = () => 7;
		fireEvent.click(button("preview.point.start"));
		expect(onPoint).toHaveBeenCalledWith(7);
		rerender({ onPoint, onCancelPoint, pointing: true });
		const cancel = button("preview.point.cancel");
		expect(cancel).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(cancel);
		expect(onCancelPoint).toHaveBeenCalledWith(7);
		rerender({ onPoint, pointing: true });
		fireEvent.click(button("preview.point.cancel"));
		expect(onPoint).toHaveBeenCalledTimes(1);
	});
});
