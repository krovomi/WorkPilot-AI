/**
 * Mock implementation for context and memory operations
 */

export const contextMock = {
	getProjectContext: async () => ({
		success: true,
		data: {
			projectIndex: null,
			memoryStatus: null,
			memoryState: null,
			recentMemories: [],
			isLoading: false,
		},
	}),

	refreshProjectIndex: async () => ({
		success: false,
		error: "Not available in browser mock",
	}),

	searchMemories: async () => ({
		success: true,
		data: [],
	}),

	getRecentMemories: async () => ({
		success: true,
		data: [],
	}),
};
