/**
 * The team's scale in Settings › Temps estimés: how many hours a person
 * without AI takes at each points level, each row drawn on the time ruler
 * (`rule-scale.ts`) so the scale reads at a glance. « Affiner avec l'IA »
 * asks the person's model (any provider) for a scale read from the project's
 * cards; it is shown beside the current one and applied only on request.
 */
import { Loader2, RotateCcw, Sparkles } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SCALE_POINTS, type TimePair } from "../../../../shared/types/time-ranges";
import type { TimeScaleProposal } from "../../../../shared/types/time-scale-refine";
import { cn } from "../../../lib/utils";
import { RULE_TICKS, rulePosition, SCENARIO_COLOR } from "../../time-ranges/rule-scale";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";

/** A scale value as typed: blank keeps the default; else hours, 0.1 to 2000. */
export function hoursOf(raw: string): number | undefined {
	const value = Number(raw.replace(",", ".").trim());
	return raw.trim() !== "" && Number.isFinite(value) && value >= 0.1 && value <= 2000 ? value : undefined;
}

function Span({ pair, className }: { readonly pair: TimePair; readonly className: string }) {
	const left = rulePosition(pair[0] * 60);
	const right = rulePosition(pair[1] * 60);
	return (
		<span
			className={cn("absolute inset-y-0 rounded-full", className)}
			style={{ left: `${left}%`, width: `${Math.max(1, right - left)}%` }}
		/>
	);
}

export function ScaleEditor({
	projectId,
	scale,
	defaults,
	custom,
	onChange,
	onReset,
}: {
	readonly projectId: string;
	/** The scale in force (saved or being edited), hours low / high per level. */
	readonly scale: readonly TimePair[];
	readonly defaults: readonly TimePair[];
	/** The team changed it: « Revenir aux valeurs de départ » is offered. */
	readonly custom: boolean;
	readonly onChange: (index: number, pair: TimePair) => void;
	readonly onReset: () => void;
}) {
	const { t, i18n } = useTranslation(["settings", "tasks"]);
	const base = "settings:timeEstimates.scale";
	const number = (value: number) => new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(value);
	const [draft, setDraft] = useState<Record<string, string>>({});
	const [refining, setRefining] = useState(false);
	const [proposal, setProposal] = useState<TimeScaleProposal | null>(null);
	const [refineError, setRefineError] = useState<string | null>(null);

	const cell = (index: number, end: 0 | 1) => draft[`${index}-${end}`] ?? String(scale[index][end]);
	const type = (index: number, end: 0 | 1, raw: string) => {
		setDraft((previous) => ({ ...previous, [`${index}-${end}`]: raw }));
		const value = hoursOf(raw);
		if (value === undefined) return;
		const next: TimePair = [scale[index][0], scale[index][1]];
		next[end] = value;
		onChange(index, next);
	};

	async function refine() {
		setRefining(true);
		setRefineError(null);
		setProposal(null);
		const result = await globalThis.electronAPI.refineTimeScale({ projectId, scale: scale.map((pair) => [pair[0], pair[1]]) });
		setRefining(false);
		if (result.success && result.data) setProposal(result.data);
		else setRefineError(t(`${base}.refineErrors.${result.error ?? "no_answer"}`, t(`${base}.refineErrors.no_answer`)));
	}

	function apply() {
		if (!proposal) return;
		proposal.scale.forEach((pair, index) => onChange(index, pair));
		setDraft({});
		setProposal(null);
	}

	return (
		<div className="space-y-3">
			<div className="grid grid-cols-[3.5rem_auto_1fr] items-center gap-x-3 gap-y-2">
				<span />
				<span className="text-[11px] text-muted-foreground">{t(`${base}.hoursHeader`)}</span>
				<div className="relative h-4 text-[10px] text-muted-foreground" aria-hidden>
					{RULE_TICKS.map((tick) => (
						<span key={tick.key} className="absolute -translate-x-1/2" style={{ left: `${rulePosition(tick.minutes)}%` }}>
							{t(`tasks:timeRanges.${tick.key}`)}
						</span>
					))}
				</div>
				{SCALE_POINTS.map((points, index) => {
					const invalid = ([0, 1] as const).some((end) => hoursOf(cell(index, end)) === undefined) || scale[index][0] > scale[index][1];
					const proposed = proposal?.scale[index];
					return (
						<div key={points} className="contents" data-testid={`scale-row-${points}`}>
							<span className="text-xs font-medium tabular-nums text-foreground">{t(`${base}.points`, { count: points })}</span>
							<div className="flex items-center gap-1">
								{([0, 1] as const).map((end) => (
									<Input
										key={end}
										aria-label={t(end === 0 ? `${base}.low` : `${base}.high`, { count: points })}
										inputMode="decimal"
										value={cell(index, end)}
										placeholder={String(defaults[index][end])}
										onChange={(event) => type(index, end, event.target.value)}
										aria-invalid={invalid}
										className="h-7 w-16 px-2 text-xs tabular-nums"
									/>
								))}
								<span className="text-[11px] text-muted-foreground">{t(`${base}.unit`)}</span>
							</div>
							<div className="relative h-2.5 rounded-full bg-muted">
								<Span pair={scale[index]} className={SCENARIO_COLOR.manual} />
								{proposed && (
									<Span pair={proposed} className="-inset-y-1 border-2 border-dashed border-violet-500 bg-transparent" />
								)}
							</div>
						</div>
					);
				})}
			</div>

			{proposal && (
				<div className="space-y-2 rounded-lg border border-dashed border-violet-500/60 bg-violet-500/5 p-3" data-testid="scale-proposal">
					<p className="text-xs font-medium text-foreground">{t(`${base}.proposalTitle`, { count: proposal.cards })}</p>
					<p className="text-xs text-muted-foreground">
						{proposal.scale
							.map((pair, index) =>
								t(`${base}.proposalLevel`, { count: SCALE_POINTS[index], low: number(pair[0]), high: number(pair[1]) }),
							)
							.join(" · ")}
					</p>
					{proposal.summary && <p className="text-xs text-muted-foreground">{proposal.summary}</p>}
					<div className="flex gap-2">
						<Button size="sm" onClick={apply}>
							{t(`${base}.apply`)}
						</Button>
						<Button size="sm" variant="ghost" onClick={() => setProposal(null)}>
							{t(`${base}.dismiss`)}
						</Button>
					</div>
				</div>
			)}

			<div className="flex flex-wrap items-center gap-2">
				<Button size="sm" variant="outline" onClick={() => void refine()} disabled={refining}>
					{refining ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Sparkles className="size-3.5" aria-hidden />}
					{t(refining ? `${base}.refining` : `${base}.refine`)}
				</Button>
				{custom && (
					<Button
						size="sm"
						variant="ghost"
						onClick={() => {
							setDraft({});
							onReset();
						}}
					>
						<RotateCcw className="size-3.5" aria-hidden />
						{t(`${base}.reset`)}
					</Button>
				)}
				{refineError && (
					<span role="alert" className="text-xs text-destructive">
						{refineError}
					</span>
				)}
			</div>
			<p className="text-[11px] text-muted-foreground">{t(`${base}.refineData`)}</p>
		</div>
	);
}
