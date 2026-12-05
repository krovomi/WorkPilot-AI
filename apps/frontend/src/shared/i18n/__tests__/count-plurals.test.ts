/**
 * « 1 tâches » : a message that takes a count needs a singular and a plural.
 *
 * i18next picks `key_one` or `key_other` from `count` (Intl.PluralRules; in
 * French, 0 and 1 take `_one`). A key with only one text shows that text for
 * every count, so « Supprimer {{count}} tâches » read « Supprimer 1 tâches »,
 * and « tâche(s) » hid the problem in some 270 other messages.
 *
 * So every key whose text holds `{{count}}` declares `_one` and `_other`
 * (or the unsuffixed singular next to `_other`), in both languages, unless it
 * reads the same whatever the count. Those are listed below: the count sits
 * in parentheses or after a colon, is a duration or a fraction (« 3 / 12 »),
 * or the message is only shown for two or more (`kickerMany`, a split task).
 * A key listed here that no longer exists, or no longer takes a count, fails.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const LOCALES = path.resolve(import.meta.dirname, "..", "locales");

/** `namespace:key` whose text reads the same for 1 and for many. */
const SAME_FOR_ANY_COUNT = new Set([
	"administration:overview.queued",
	"administration:overview.ofTotal",
	"agentCoach:tipsTitle",
	"agentCoach:profile.check.deviation",
	"agentTools:promptPreview.badges.domainAddendum",
	"agentTools:promptPreview.allowedTools",
	"agentTools:promotion.reasoning",
	"agentTools:virtualReviewer.chars",
	"cicdTriggers:figures.falseAlarmsValue",
	"codeReview:workspace.addFiles",
	"common:prReview.selectCriticalHigh",
	"common:prReview.logs.showMore",
	"common:prReview.logs.hideMore",
	"common:downloads.hoursRemaining",
	"common:downloads.minutesRemaining",
	"common:downloads.secondsRemaining",
	"common:roadmapProgress.timeAgo.seconds",
	"common:roadmapProgress.timeAgo.minutes",
	"common:roadmapProgress.timeAgo.hours",
	"common:roadmapProgress.timeAgo.days",
	"common:terminalGrid.count",
	"common:activityCentre.toast.finishedMany",
	"common:activityCentre.toast.failedMany",
	"common:modelCatalog.minutesAgo",
	"common:modelCatalog.hoursAgo",
	"common:modelCatalog.daysAgo",
	"common:githubIssues.batch.andMore",
	"compliance:controls.inPeriod",
	"context:serviceSections.apiRoutes",
	"context:serviceSections.databaseModels",
	"context:serviceSections.dependencies",
	"context:serviceSections.more",
	"context:serviceSections.environmentVariables",
	"context:lifecycle.pins",
	"contextMesh:patterns.title",
	"contextMesh:handbook.title",
	"contextMesh:transfers.title",
	"contextMesh:recommendations.title",
	"contextMesh:projects.title",
	"documentation:drafts.count",
	"gitSurgeon:branches.deleteHint",
	"gitlab:findings.selectImportant",
	"learningLoop:patterns.title",
	"missionControl:agentPanel.files",
	"navigation:experimental.show",
	"navigation:cliTools.updateAll",
	"navigation:menuMode.essentialHint",
	"navigation:hidden.count",
	"onboardingAgent:filters.all",
	"performanceProfiler:results.bottlenecks",
	"performanceProfiler:results.optimizations",
	"pixelOffice:seasons.progress",
	"refactoring:smells.title",
	"refactoring:proposals.title",
	"replay:more",
	"replay:hitCount",
	"roadmap:competitorAnalysis.painPointsCount",
	"roadmap:phaseCard.featuresCount",
	"selfHealing:trends.empty",
	"selfHealing:trends.snapshots",
	"selfHealing:groups.reports",
	"selfHealing:bisect.tested",
	"settings:sections.accounts.gatewayCatalog.more",
	"settings:sections.accounts.gatewayRouting.fallbacksHint",
	"settings:azureDevOps.connectionWorkItemCount",
	"settings:projectSections.linear.tasksAvailable",
	"settings:linearImport.moreLabels",
	"specApproval:server.waiting",
	"taskReview:taskPanel.moreFiles",
	"tasks:readiness.kickerMany",
	"tasks:statusNotifications.split.description",
	"tasks:kanban.aging.days",
	"tasks:kanban.aging.hours",
	"tasks:kanban.aging.minutes",
	"tasks:kanban.wipLimit.exceeded",
	"tasks:kanban.a11y.cardFocus",
	"tasks:kanban.ask.idea.length",
	"tasks:kanban.sprints.planning.quick.all",
	"tasks:kanban.sprints.planning.quick.urgent",
	"tasks:kanban.sprints.planning.quick.bugs",
	"tasks:kanban.sprints.planning.quick.unestimated",
	"tasks:form.autoSplit.maxLinesPlaceholder",
	"tasks:modal.tabs.subtasks",
	"tasks:verify.badge.endpoints",
	"tasks:contextManagement.gauge.cacheRewrites",
	"tasks:split.parentBadge",
	"tasks:split.parentTooltip",
	"tasks:cardLabels.full",
	"techDebt:trendFrom",
	"techDebt:trendTo",
	"visualProgramming:checksCount",
]);

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function flatten(node: unknown, prefix = "", out = new Map<string, string>()) {
	if (node && typeof node === "object" && !Array.isArray(node)) {
		for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
			flatten(value, prefix ? `${prefix}.${key}` : key, out);
		}
	} else if (typeof node === "string") {
		out.set(prefix, node);
	}
	return out;
}

const load = (locale: "en" | "fr", file: string) =>
	flatten(JSON.parse(readFileSync(path.join(LOCALES, locale, file), "utf-8")));

const files = readdirSync(path.join(LOCALES, "en")).filter((f) => f.endsWith(".json"));

/** Keys whose text takes a count but have no plural form, as `namespace:key`. */
function withoutPlural(locale: "en" | "fr"): string[] {
	const found: string[] = [];
	for (const file of files) {
		const ns = file.replace(/\.json$/, "");
		const keys = load(locale, file);
		for (const [key, text] of keys) {
			if (!text.includes("{{count}}") || PLURAL_SUFFIX.test(key)) continue;
			if (keys.has(`${key}_other`)) continue;
			found.push(`${ns}:${key}`);
		}
	}
	return found;
}

describe("messages that take a count", () => {
	for (const locale of ["en", "fr"] as const) {
		it(`have a singular and a plural in ${locale}, or read the same for any count`, () => {
			expect(withoutPlural(locale).filter((key) => !SAME_FOR_ANY_COUNT.has(key))).toEqual([]);
		});
	}

	it("lists only keys that exist and still take a count without plural forms", () => {
		const live = new Set([...withoutPlural("en"), ...withoutPlural("fr")]);
		expect([...SAME_FOR_ANY_COUNT].filter((key) => !live.has(key))).toEqual([]);
	});

	it("never writes « (s) » after a count", () => {
		const hedged: string[] = [];
		for (const locale of ["en", "fr"] as const) {
			for (const file of files) {
				for (const [key, text] of load(locale, file)) {
					if (text.includes("{{count}}") && /\w\((s|x|es|ies)\)/.test(text)) {
						hedged.push(`${locale}/${file}:${key}`);
					}
				}
			}
		}
		expect(hedged).toEqual([]);
	});
});
