import { create } from "zustand";
import type { BlastRadiusReport } from "../../preload/api/modules/blast-radius-api";

interface BlastRadiusState {
	/** The root the report, the error or the running analysis belongs to. */
	root: string | null;
	report: BlastRadiusReport | null;
	loading: boolean;
	/** Main's reason, or "" when it gave none. */
	error: string | null;
	analyze: (projectRoot: string, targets: string[]) => Promise<void>;
	clear: () => void;
}

export const useBlastRadiusStore = create<BlastRadiusState>((set) => ({
	root: null,
	report: null,
	loading: false,
	error: null,
	analyze: async (projectRoot, targets) => {
		set({ root: projectRoot, report: null, loading: true, error: null });
		try {
			const report = await window.electronAPI.analyzeBlastRadius(
				projectRoot,
				targets,
			);
			set({ report });
		} catch (e) {
			set({ error: e instanceof Error ? e.message : "" });
		} finally {
			set({ loading: false });
		}
	},
	clear: () => set({ root: null, report: null, error: null }),
}));
