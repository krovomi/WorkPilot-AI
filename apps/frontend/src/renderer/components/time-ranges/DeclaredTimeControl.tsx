/**
 * « Temps passé » on a finished card: a person may say how long they spent on
 * it, as a bracket, with an AI's help (mix) or without (manual). It feeds the
 * mix and manual ranges of the next cards (`buildTimeHistory`).
 *
 * GDPR: optional and off by default (`useDeclareTimeAllowed`); kept on the
 * card without any author, never in minutes, and read only in aggregate,
 * from 5 cards on. Removing it is always possible.
 */
import { Check, Pencil, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isTaskEffectivelyComplete } from "../../../shared/progress";
import type { Task } from "../../../shared/types";
import { DECLARED_TIME_BRACKETS, type DeclaredTaskTime, type DeclaredTimeBracket } from "../../../shared/types/time-ranges";
import { useDeclareTimeAllowed } from "../../hooks/useDeclareTimeAllowed";
import { cn } from "../../lib/utils";
import { saveCardMetadata } from "../../stores/task-flag-actions";
import { SCENARIO_COLOR } from "./rule-scale";

const MODES: ReadonlyArray<DeclaredTaskTime["mode"]> = ["mix", "manual"];

export function DeclaredTimeControl({ task }: { readonly task: Task }) {
	const { t } = useTranslation(["tasks"]);
	const allowed = useDeclareTimeAllowed(task.projectId);
	const declared = task.metadata?.declaredTime;
	const [editing, setEditing] = useState(false);
	const [mode, setMode] = useState<DeclaredTaskTime["mode"]>(declared?.mode ?? "mix");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!allowed || !isTaskEffectivelyComplete(task.status, task.reviewReason)) return null;
	const base = "tasks:timeRanges.declare";

	async function save(value: DeclaredTaskTime | undefined) {
		setSaving(true);
		setError(null);
		const result = await saveCardMetadata(task.id, { declaredTime: value });
		setSaving(false);
		if (result.success) setEditing(false);
		else setError(result.error ?? t(`${base}.failed`));
	}

	if (declared && !editing) {
		return (
			<div className="flex flex-wrap items-center gap-2 text-xs" data-testid="declared-time">
				<span className={cn("size-2 rounded-full", SCENARIO_COLOR[declared.mode])} aria-hidden />
				<span className="text-foreground">
					{t(`${base}.declared`, {
						bracket: t(`${base}.bracket.${declared.bracket}`),
						mode: t(`${base}.mode.${declared.mode}`),
					})}
				</span>
				<button
					type="button"
					className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
					onClick={() => {
						setMode(declared.mode);
						setEditing(true);
					}}
				>
					<Pencil className="size-3" aria-hidden />
					{t(`${base}.change`)}
				</button>
				<button
					type="button"
					className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
					disabled={saving}
					onClick={() => void save(undefined)}
				>
					<X className="size-3" aria-hidden />
					{t(`${base}.remove`)}
				</button>
				{error && (
					<span role="alert" className="text-destructive">
						{error}
					</span>
				)}
			</div>
		);
	}

	if (!editing) {
		return (
			<button
				type="button"
				className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
				onClick={() => setEditing(true)}
			>
				{t(`${base}.open`)}
			</button>
		);
	}

	const pick = (bracket: DeclaredTimeBracket) => void save({ mode, bracket });
	return (
		<fieldset className="space-y-2 rounded-lg border border-border p-3" data-testid="declare-time-form" disabled={saving}>
			<legend className="px-1 text-xs font-medium text-foreground">{t(`${base}.title`)}</legend>
			<fieldset className="inline-flex rounded-md bg-muted p-0.5">
				<legend className="sr-only">{t(`${base}.modeLabel`)}</legend>
				{MODES.map((value) => (
					<button
						key={value}
						type="button"
						aria-pressed={mode === value}
						className={cn(
							"inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs",
							mode === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground",
						)}
						onClick={() => setMode(value)}
					>
						<span className={cn("size-2 rounded-full", SCENARIO_COLOR[value])} aria-hidden />
						{t(`${base}.mode.${value}`)}
					</button>
				))}
			</fieldset>
			<div className="flex flex-wrap gap-1.5">
				{DECLARED_TIME_BRACKETS.map((bracket) => {
					const current = declared?.bracket === bracket && declared.mode === mode;
					return (
						<button
							key={bracket}
							type="button"
							aria-pressed={current}
							className={cn(
								"inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors",
								current
									? "border-primary bg-primary/10 text-foreground"
									: "border-border text-muted-foreground hover:border-primary/60 hover:text-foreground",
							)}
							onClick={() => pick(bracket)}
						>
							{current && <Check className="size-3" aria-hidden />}
							{t(`${base}.bracket.${bracket}`)}
						</button>
					);
				})}
			</div>
			<p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
				<ShieldCheck className="mt-px size-3 shrink-0" aria-hidden />
				{t(`${base}.privacy`)}
			</p>
			<div className="flex items-center gap-3">
				<button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => setEditing(false)}>
					{t(`${base}.cancel`)}
				</button>
				{error && (
					<span role="alert" className="text-xs text-destructive">
						{error}
					</span>
				)}
			</div>
		</fieldset>
	);
}
