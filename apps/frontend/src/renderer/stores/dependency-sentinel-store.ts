import { create } from "zustand";
import { subscribeWithSelector } from "zustand/middleware";

interface DependencySentinelState {
	isOpen: boolean;
	openDialog: () => void;
	closeDialog: () => void;
}

export const useDependencySentinelStore = create<DependencySentinelState>()(
	subscribeWithSelector((set) => ({
		isOpen: false,
		openDialog: () => set({ isOpen: true }),
		closeDialog: () => set({ isOpen: false }),
	})),
);

export const openDependencySentinelDialog = () => {
	useDependencySentinelStore.getState().openDialog();
};
