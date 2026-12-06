/**
 * README shots of the task panel (1.8.0): the « Changes » tab while the agent
 * writes (the files of the future PR, by subtask, with the diff of the file
 * being written) and the « Working docs » tab (what the agent prepared, the
 * plan read as phases). Used by capture-desktop.cjs.
 *
 * Each INIT function runs in the page before the app (page.addInitScript), so
 * it holds everything it needs: no closure over this file. Everything in it is
 * invented, like demo-data.js.
 */

/** « One-page checkout » (t-05) with a worktree whose files change while the agent writes. */
function liveChanges() {
	const o = window.__DEMO_OVERRIDES__;
	const taskId = "t-05";
	const root = "/home/demo/acme-storefront";
	const worktree = `${root}/.workpilot/worktrees/tasks/018-checkout`;
	const getTasks = o.getTasks;
	o.getTasks = async (projectId) => {
		const result = await getTasks(projectId);
		return {
			...result,
			data: result.data.map((task) =>
				task.id === taskId
					? {
							...task,
							subtasks: task.subtasks.map((s) =>
								s.id === "s1"
									? {
											...s,
											files: [
												"src/checkout/machine.ts",
												"src/checkout/machine.test.ts",
											],
										}
									: s.id === "s2"
										? {
												...s,
												files: [
													"src/checkout/Address.tsx",
													"src/checkout/address-autocomplete.ts",
													"src/checkout/CheckoutPage.tsx",
												],
											}
										: s,
							),
						}
					: task,
			),
		};
	};
	const file = (path, status, additions, deletions, uncommitted = false) => ({
		path,
		status,
		additions,
		deletions,
		uncommitted,
	});
	const files = [
		file("src/checkout/machine.ts", "added", 142, 0),
		file("src/checkout/machine.test.ts", "added", 96, 0),
		file("src/checkout/Address.tsx", "added", 118, 0),
		file("src/checkout/address-autocomplete.ts", "added", 64, 0),
		file("src/checkout/CheckoutPage.tsx", "modified", 31, 58),
		file("src/checkout/Payment.tsx", "added", 87, 0, true),
		file("src/checkout/stripe.ts", "modified", 12, 3, true),
	];
	// Three successive reads: the agent writes stripe.ts, then Payment.tsx;
	// the activity rail tells the difference between two reads.
	const read = (list, last, secondsAgo) => ({
		taskId,
		exists: true,
		files: list,
		additions: list.reduce((n, f) => n + f.additions, 0),
		deletions: list.reduce((n, f) => n + f.deletions, 0),
		baseBranch: "develop",
		lastChangedPath: last,
		updatedAt: new Date(Date.now() - secondsAgo * 1000).toISOString(),
		source: "worktree",
	});
	const committed = files.filter((f) => !f.uncommitted);
	const reads = [
		read(committed, "src/checkout/CheckoutPage.tsx", 60),
		read([...committed, files[6]], "src/checkout/stripe.ts", 30),
		read(files, "src/checkout/Payment.tsx", 0),
	];
	o.watchTaskChanges = async (id) =>
		id === taskId
			? { success: true, data: reads[0] }
			: {
					success: true,
					data: {
						...reads[0],
						taskId: id,
						exists: false,
						files: [],
						additions: 0,
						deletions: 0,
						lastChangedPath: null,
					},
				};
	o.onTaskChangesUpdated = (callback) => {
		window.__DEMO_CHANGES_PUSH__ = (i) =>
			callback({ ...reads[i], updatedAt: new Date().toISOString() });
		return () => {};
	};
	o.getWorktreeStatus = async (id) => ({
		success: true,
		data:
			id === taskId
				? {
						exists: true,
						worktreePath: worktree,
						branch: "workpilot/018-checkout",
						baseBranch: "develop",
					}
				: { exists: false },
	});
	const payment = [
		'import { PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";',
		'import { useCheckout } from "./machine";',
		"",
		"export function Payment() {",
		"  const stripe = useStripe();",
		"  const elements = useElements();",
		"  const { state, send } = useCheckout();",
		"",
		"  async function pay(event: React.FormEvent) {",
		"    event.preventDefault();",
		"    if (!stripe || !elements) return;",
		'    send({ type: "PAY" });',
		"    const { error } = await stripe.confirmPayment({",
		"      elements,",
		'      redirect: "if_required",',
		"    });",
		'    send(error ? { type: "PAYMENT_FAILED", message: error.message } : { type: "PAID" });',
		"  }",
		"",
		"  return (",
		'    <form onSubmit={pay} className="checkout-step">',
		'      <PaymentElement options={{ layout: "tabs" }} />',
		'      {state.error && <p role="alert">{state.error}</p>}',
		'      <button type="submit" disabled={state.paying}>Pay {state.total}</button>',
		"    </form>",
		"  );",
		"}",
	];
	o.getFileDiff = async (_id, path) => ({
		success: true,
		data: {
			path,
			status: "added",
			additions: payment.length,
			deletions: 0,
			patch: [
				`diff --git a/${path} b/${path}`,
				"new file mode 100644",
				"--- /dev/null",
				`+++ b/${path}`,
				`@@ -0,0 +1,${payment.length} @@`,
				...payment.map((line) => `+${line}`),
			].join("\n"),
		},
	});
}

/** « One-page checkout » with its spec folder: the request, the spec, the plan and the reports. */
function workingDocs() {
	const o = window.__DEMO_OVERRIDES__;
	const taskId = "t-05";
	const spec = "/home/demo/acme-storefront/.workpilot/specs/018-checkout";
	const getTasks = o.getTasks;
	o.getTasks = async (projectId) => {
		const result = await getTasks(projectId);
		return {
			...result,
			data: result.data.map((task) =>
				task.id === taskId ? { ...task, specsPath: spec } : task,
			),
		};
	};
	const step = (id, description, status, files) => ({
		id,
		description,
		status,
		files_to_create: files,
	});
	const plan = {
		feature: "One-page checkout",
		phases: [
			{
				name: "Checkout flow",
				subtasks: [
					step(
						"1.1",
						"Checkout state machine (address → payment → review)",
						"completed",
						["src/checkout/machine.ts"],
					),
					step(
						"1.2",
						"Address autocomplete with inline validation",
						"completed",
						["src/checkout/Address.tsx"],
					),
				],
			},
			{
				name: "Payment and confirmation",
				subtasks: [
					step(
						"2.1",
						"Stripe Payment Element in the single step",
						"in_progress",
						["src/checkout/Payment.tsx"],
					),
					step("2.2", "Order review and confirmation", "pending", [
						"src/checkout/Review.tsx",
					]),
				],
			},
			{
				name: "Validation",
				subtasks: [
					step("3.1", "E2E tests of the whole checkout", "pending", [
						"e2e/checkout.spec.ts",
					]),
				],
			},
		],
	};
	const docs = {
		"requirements.json": JSON.stringify({
			task_description:
				"Merge shipping, payment and review into a single step with inline validation.",
			workflow_type: "feature",
			acceptance_criteria: [
				"One page from cart to confirmation",
				"Errors shown next to their field",
			],
		}),
		"spec.md":
			"# One-page checkout\n\n## Goal\n\nShipping, payment and review on one page, validated as the customer types.\n\n## Out of scope\n\n- Saved cards\n- Guest accounts\n",
		"implementation_plan.json": JSON.stringify(plan, null, 2),
		"context.json": JSON.stringify({
			files_to_modify: ["src/checkout/CheckoutPage.tsx"],
		}),
		"complexity_assessment.json": JSON.stringify({
			complexity: "standard",
			confidence: 0.82,
		}),
		"qa_report.md": "# QA\n\nNot run yet.\n",
		"agent-notes.md":
			"# Notes\n\nStripe test keys come from the environment.\n",
	};
	const sub = {
		"memory/session_1.json": JSON.stringify({
			subtask: "1.1",
			outcome: "done",
		}),
		"memory/session_2.json": JSON.stringify({
			subtask: "1.2",
			outcome: "done",
		}),
	};
	const entry = (dir, name, isDirectory = false) => ({
		name,
		path: `${dir}/${name}`,
		isDirectory,
	});
	o.listDirectory = async (dir) => {
		if (dir === spec)
			return {
				success: true,
				data: [
					...Object.keys(docs).map((n) => entry(spec, n)),
					entry(spec, "memory", true),
				],
			};
		if (dir === `${spec}/memory`)
			return {
				success: true,
				data: ["session_1.json", "session_2.json"].map((n) => entry(dir, n)),
			};
		return { success: true, data: [] };
	};
	o.readFile = async (path) => {
		const rel = path.startsWith(`${spec}/`)
			? path.slice(spec.length + 1)
			: path;
		const text = docs[rel] ?? sub[rel];
		return text === undefined
			? { success: false, error: "not found" }
			: { success: true, data: text };
	};
}

const INIT = {
	"task-changes": liveChanges,
	"working-docs": workingDocs,
};

/** Opens « One-page checkout » on one of its tabs. */
async function openTaskTab(page, tab) {
	await page.waitForTimeout(1500);
	await page.getByText("One-page checkout", { exact: true }).first().click();
	await page.waitForTimeout(1500);
	await page.getByRole("tab", { name: tab }).first().click();
	await page.waitForTimeout(1500);
}

function shots() {
	return {
		// « Changes »: the files of the future PR by subtask, the file the agent writes open.
		"task-changes": async (page) => {
			await openTaskTab(page, /Changes/);
			for (const i of [1, 2]) {
				await page.evaluate((n) => window.__DEMO_CHANGES_PUSH__?.(n), i);
				await page.waitForTimeout(900);
			}
			await page.getByText("Payment.tsx").first().click();
			await page.waitForTimeout(1500);
		},
		// « Working docs »: what the agent prepared, the plan read as phases and steps.
		"working-docs": async (page) => {
			await openTaskTab(page, "Working docs");
			await page.getByText("The plan", { exact: true }).first().click();
			await page.waitForTimeout(1500);
		},
	};
}

module.exports = { INIT, shots };
