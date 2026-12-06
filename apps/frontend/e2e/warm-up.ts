/**
 * Playwright global setup of the Electron specs: start the built app once,
 * before the first spec, and close it.
 *
 * The first Electron start on a fresh CI runner is cold (the binary, the
 * fonts, the V8 and GPU caches are read from disk for the first time): it has
 * taken more than 60 s to render, where every later start takes about 2 s.
 * Charged to the first spec, that start made it time out once and pass on its
 * retry, and `failOnFlakyTests` then failed the whole run. Paid here, with a
 * budget of its own, it no longer counts against any spec.
 *
 * A warm-up that does not render in time is not a failure of its own: the
 * specs that follow still start the app with their usual budget and report
 * what is wrong.
 */
import { launchIsolatedApp } from "./app-harness";

/** A cold first start, with room to spare; later starts take about 2 s. */
const COLD_START_MS = 180_000;

export default async function warmUp(): Promise<void> {
	const started = Date.now();
	try {
		const app = await launchIsolatedApp({ firstRenderMs: COLD_START_MS });
		await app.close();
		process.stdout.write(`[e2e warm-up] first start rendered in ${Math.round((Date.now() - started) / 1000)} s\n`);
	} catch (error) {
		process.stderr.write(`[e2e warm-up] the app did not render within ${COLD_START_MS / 1000} s: ${String(error)}\n`);
	}
}
