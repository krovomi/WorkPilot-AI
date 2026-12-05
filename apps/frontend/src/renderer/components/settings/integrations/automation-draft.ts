/**
 * An automation rule as its edit form holds it, and back: shared by the
 * project's Automations panel and Settings › Planner, which edits the
 * scheduled ones of every project.
 */
import type {
	AutomationRule,
	AutomationTriggerType,
	EngineTrio,
	ScheduleChainStep,
	TaskKind,
} from "../../../../shared/types";

/** Monday first, as the day buttons show them (0 is Sunday). */
export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

export interface Draft {
	id?: string;
	name: string;
	enabled: boolean;
	type: AutomationTriggerType;
	label: string;
	branch: string;
	base: string;
	time: string;
	days: number[];
	/** `schedule`: a cron expression instead of the time and days, when the rule has one. */
	cron: string;
	/** `schedule`: the cards that follow the first one (Settings › Planner). */
	chain: ScheduleChainStep[];
	title: string;
	prompt: string;
	/** `prod_incident`: the Sentry organisation, project and host; empty for the inbox only. */
	sentryOrg: string;
	sentryProject: string;
	sentryHost: string;
	kind: TaskKind | "";
	engine: EngineTrio | null;
	draft: boolean;
	dailyCap: number;
}

export function emptyDraft(): Draft {
	return {
		name: "",
		enabled: true,
		type: "issue_labeled",
		label: "",
		branch: "",
		base: "",
		time: "09:00",
		days: [1, 2, 3, 4, 5],
		cron: "",
		chain: [],
		title: "",
		prompt: "",
		sentryOrg: "",
		sentryProject: "",
		sentryHost: "",
		kind: "",
		engine: null,
		draft: true,
		dailyCap: 3,
	};
}

export function draftOf(rule: AutomationRule): Draft {
	const draft = emptyDraft();
	const trigger = rule.trigger;
	return {
		...draft,
		id: rule.id,
		name: rule.name,
		enabled: rule.enabled,
		type: trigger.type,
		label: trigger.type === "issue_labeled" ? trigger.label : "",
		branch: trigger.type === "ci_failed" ? (trigger.branch ?? "") : "",
		base: trigger.type === "pr_opened" ? (trigger.base ?? "") : "",
		...(trigger.type === "schedule" && {
			...(trigger.cron !== undefined
				? { cron: trigger.cron }
				: { time: trigger.time, days: trigger.days }),
			chain: trigger.chain ?? [],
			title: trigger.title,
			prompt: trigger.prompt,
		}),
		...(trigger.type === "prod_incident" && {
			sentryOrg: trigger.org ?? "",
			sentryProject: trigger.project ?? "",
			sentryHost: trigger.host ?? "",
		}),
		kind: rule.kind ?? "",
		engine: rule.engine ?? null,
		draft: rule.draft,
		dailyCap: rule.dailyCap,
	};
}

export function ruleInput(draft: Draft): Record<string, unknown> {
	const trigger =
		draft.type === "issue_labeled"
			? { type: draft.type, label: draft.label }
			: draft.type === "ci_failed"
				? { type: draft.type, branch: draft.branch }
				: draft.type === "pr_opened"
					? { type: draft.type, base: draft.base }
					: draft.type === "prod_incident"
						? {
								type: draft.type,
								org: draft.sentryOrg.trim(),
								project: draft.sentryProject.trim(),
								host: draft.sentryHost.trim(),
							}
						: {
							type: draft.type,
							...(draft.cron ? { cron: draft.cron } : { time: draft.time, days: draft.days }),
							title: draft.title,
							prompt: draft.prompt,
							...(draft.chain.length > 0 && { chain: draft.chain }),
						};
	return {
		...(draft.id && { id: draft.id }),
		name: draft.name,
		enabled: draft.enabled,
		trigger,
		...(draft.kind && { kind: draft.kind }),
		...(draft.engine && { engine: draft.engine }),
		draft: draft.draft,
		dailyCap: draft.dailyCap,
	};
}
