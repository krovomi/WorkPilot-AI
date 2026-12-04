/**
 * @vitest-environment node
 *
 * The preview's element picker when the page does not play along: nothing
 * to cancel, the DevTools detaching mid-pick, a clicked node the page no
 * longer has, a node without computed styles, and one without a box (or with
 * an empty one) that gives no image.
 */

import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ webContents: { fromId: () => undefined } }));

import { cancelPick, pickElement } from "../preview-point";

class FakeDebugger extends EventEmitter {
	attached = false;
	sent: string[] = [];
	constructor(private readonly replies: Record<string, (params: unknown) => unknown>) {
		super();
	}
	isAttached() {
		return this.attached;
	}
	attach() {
		this.attached = true;
	}
	detach() {
		this.attached = false;
	}
	async sendCommand(method: string, params?: unknown) {
		this.sent.push(method);
		const reply = this.replies[method];
		return reply ? reply(params) : {};
	}
}

function guest(dbg: FakeDebugger) {
	return Object.assign(new EventEmitter(), {
		id: 11,
		debugger: dbg,
		isDestroyed: () => false,
		getURL: () => "http://localhost:3000/",
		capturePage: vi.fn(async () => ({ isEmpty: () => false, toPNG: () => Buffer.from("png") })),
	});
}

const node = { nodeId: 4, nodeType: 1, localName: "span" };

function pick(dbg: FakeDebugger) {
	const view = guest(dbg);
	const picking = pickElement(view as unknown as Electron.WebContents);
	return { view, picking };
}

async function click(dbg: FakeDebugger) {
	await vi.waitFor(() => expect(dbg.sent).toContain("Overlay.setInspectMode"));
	dbg.emit("message", {}, "Overlay.inspectNodeRequested", { backendNodeId: 42 });
}

describe("the element picker", () => {
	it("has nothing to cancel on a preview where no pick waits", () => {
		expect(cancelPick(404)).toBe(false);
	});

	it("answers nothing when the DevTools detach mid-pick", async () => {
		const dbg = new FakeDebugger({});
		const { picking } = pick(dbg);
		await vi.waitFor(() => expect(dbg.sent).toContain("Overlay.setInspectMode"));
		dbg.emit("detach");
		await expect(picking).resolves.toBeNull();
	});

	it("answers nothing when the clicked node is gone from the page", async () => {
		const dbg = new FakeDebugger({
			"DOM.getDocument": () => ({ root: { nodeId: 1, nodeType: 9 } }),
			"DOM.pushNodesByBackendIdsToFrontend": () => ({ nodeIds: [] }),
		});
		const { picking } = pick(dbg);
		await click(dbg);
		await expect(picking).resolves.toBeNull();
		expect(dbg.sent).not.toContain("DOM.describeNode");
	});

	it("describes a node without styles or a box, with no image", async () => {
		const replies = {
			"DOM.getDocument": () => ({ root: { nodeId: 1, nodeType: 9 } }),
			"DOM.pushNodesByBackendIdsToFrontend": () => ({ nodeIds: [4] }),
			"DOM.describeNode": () => ({ node }),
			"DOM.getOuterHTML": () => ({ outerHTML: "<span></span>" }),
			"CSS.getComputedStyleForNode": () => {
				throw new Error("No style for this node");
			},
			"DOM.getBoxModel": () => {
				throw new Error("Could not compute box model");
			},
		};
		let dbg = new FakeDebugger(replies);
		let run = pick(dbg);
		await click(dbg);
		expect(await run.picking).toMatchObject({ node: { tag: "span", styles: {} }, image: null });

		dbg = new FakeDebugger({ ...replies, "DOM.getBoxModel": () => ({ model: { border: [5, 5, 5, 5, 5, 5, 5, 5] } }) });
		run = pick(dbg);
		await click(dbg);
		// A box of no size around a point is still 8 px wide with the margin: an image.
		expect((await run.picking)?.image).not.toBeNull();

		dbg = new FakeDebugger({
			...replies,
			// A box wholly above and left of the page: nothing on screen to capture.
			"DOM.getBoxModel": () => ({ model: { border: [-10, -10, -10, -10, -10, -10, -10, -10] } }),
		});
		run = pick(dbg);
		await click(dbg);
		expect(await run.picking).toMatchObject({ image: null });
	});
});
