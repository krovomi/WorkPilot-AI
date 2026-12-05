/**
 * The roadmap the backend writes, in snake_case or camelCase, read into the
 * app's shape: defaults for what is missing, dates parsed, and each feature
 * status mapped to a Kanban column (an unknown one goes to review).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { transformRoadmapFromSnakeCase } from "../transformers";

afterEach(() => {
	vi.useRealTimers();
});

describe("transformRoadmapFromSnakeCase", () => {
	it("reads a snake_case roadmap with its phases, milestones and features", () => {
		const roadmap = transformRoadmapFromSnakeCase(
			{
				id: "r1",
				project_name: "App",
				version: "2.0",
				vision: "Ship it",
				target_audience: { primary: "devs", secondary: ["ops"] },
				status: "active",
				metadata: { created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z" },
				phases: [
					{
						id: "ph1",
						name: "MVP",
						description: "first",
						order: 1,
						status: "in_progress",
						features: ["f1"],
						milestones: [
							{ id: "m1", title: "Beta", description: "", features: ["f1"], status: "achieved", target_date: "2026-12-01" },
							{ id: "m2", title: "GA", description: "" },
						],
					},
					{ id: "ph2", name: "Later", description: "", order: 2 },
				],
				features: [
					{
						id: "f1",
						title: "Login",
						description: "sign in",
						rationale: "needed",
						priority: "must",
						complexity: "low",
						impact: "high",
						phase_id: "ph1",
						dependencies: ["f0"],
						status: "Shipped",
						acceptance_criteria: ["works"],
						user_stories: ["as a user"],
						linked_spec_id: "001",
						competitor_insight_ids: ["c1"],
					},
				],
			},
			"p1",
		);
		expect(roadmap).toEqual({
			id: "r1",
			projectId: "p1",
			projectName: "App",
			version: "2.0",
			vision: "Ship it",
			targetAudience: { primary: "devs", secondary: ["ops"] },
			phases: [
				{
					id: "ph1",
					name: "MVP",
					description: "first",
					order: 1,
					status: "in_progress",
					features: ["f1"],
					milestones: [
						{
							id: "m1",
							title: "Beta",
							description: "",
							features: ["f1"],
							status: "achieved",
							targetDate: new Date("2026-12-01"),
						},
						{ id: "m2", title: "GA", description: "", features: [], status: "planned", targetDate: undefined },
					],
				},
				{ id: "ph2", name: "Later", description: "", order: 2, status: "planned", features: [], milestones: [] },
			],
			features: [
				{
					id: "f1",
					title: "Login",
					description: "sign in",
					rationale: "needed",
					priority: "must",
					complexity: "low",
					impact: "high",
					phaseId: "ph1",
					dependencies: ["f0"],
					status: "done",
					acceptanceCriteria: ["works"],
					userStories: ["as a user"],
					linkedSpecId: "001",
					competitorInsightIds: ["c1"],
				},
			],
			status: "active",
			createdAt: new Date("2026-11-01T00:00:00Z"),
			updatedAt: new Date("2026-11-02T00:00:00Z"),
		});
	});

	it("reads camelCase fields and fills in what is missing", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-04T10:00:00Z"));
		const roadmap = transformRoadmapFromSnakeCase(
			{
				projectName: "Camel",
				targetAudience: {},
				createdAt: "2026-10-01T00:00:00Z",
				features: [
					{
						id: "f2",
						title: "Search",
						description: "",
						phaseId: "ph9",
						acceptanceCriteria: ["fast"],
						userStories: ["find"],
						linkedSpecId: "002",
						competitorInsightIds: ["c2"],
					},
					{ id: "f3", title: "", description: "", status: "approved" },
					{ id: "f4", title: "", description: "", status: "someday" },
				],
			},
			"p2",
			"Fallback",
		);
		expect(roadmap).toMatchObject({
			id: `roadmap-${Date.now()}`,
			projectName: "Camel",
			version: "1.0",
			vision: "",
			targetAudience: { primary: "", secondary: [] },
			phases: [],
			status: "draft",
			createdAt: new Date("2026-10-01T00:00:00Z"),
			updatedAt: new Date("2026-12-04T10:00:00Z"),
		});
		expect(roadmap.features).toEqual([
			{
				id: "f2",
				title: "Search",
				description: "",
				rationale: "",
				priority: "should",
				complexity: "medium",
				impact: "medium",
				phaseId: "ph9",
				dependencies: [],
				status: "under_review",
				acceptanceCriteria: ["fast"],
				userStories: ["find"],
				linkedSpecId: "002",
				competitorInsightIds: ["c2"],
			},
			expect.objectContaining({ phaseId: "", status: "planned", acceptanceCriteria: [], userStories: [] }),
			expect.objectContaining({ status: "under_review" }),
		]);
		expect(transformRoadmapFromSnakeCase({ updated_at: "2026-09-01T00:00:00Z" }, "p3", "Named")).toMatchObject({
			projectName: "Named",
			createdAt: new Date("2026-12-04T10:00:00Z"),
			updatedAt: new Date("2026-09-01T00:00:00Z"),
		});
		expect(transformRoadmapFromSnakeCase({}, "p4").projectName).toBe("");
	});
});
