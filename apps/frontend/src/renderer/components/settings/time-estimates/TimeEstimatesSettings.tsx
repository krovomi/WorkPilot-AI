/**
 * Settings › Projet › Temps estimés: how the cards' time ranges are made
 * (docs/architecture/task-time-ranges.md). Where each range comes from now,
 * the team's points-to-hours scale for a person without AI (with « Affiner
 * avec l'IA »), the AI-help factor of the mix, the review of the agents' PR,
 * the working day, and whether people may declare the time they spent on a
 * finished card (off by default; on a server project the organization's
 * administrators decide). Saved with the project's settings
 * (`ProjectSettings.timeEstimates`), read by `resolveTimeSettings`.
 */
import { ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import defaults from "../../../../shared/time-ranges/defaults.json";
import type { Project, ProjectSettings } from "../../../../shared/types";
import { SCALE_POINTS, type TimeEstimateSettings, type TimePair, type TimeScenario } from "../../../../shared/types/time-ranges";
import { buildTimeHistory, MIN_SAMPLES, resolveTimeSettings } from "../../../../shared/utils/time-ranges";
import { useDeclareTimeAllowed } from "../../../hooks/useDeclareTimeAllowed";
import { cn } from "../../../lib/utils";
import { useTaskStore } from "../../../stores/task-store";
import { SettingsGroup, SwitchRow } from "../../project-settings/SettingsGroup";
import { SCENARIO_COLOR } from "../../time-ranges/rule-scale";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { ScaleEditor } from "./ScaleEditor";

const DEFAULT_SCALE: TimePair[] = defaults.manualHours.map((pair) => [pair[0], pair[1]]);
const BASE = "settings:timeEstimates";

/** A number field that keeps what is typed and reports only valid values. */
function NumberField({
	id,
	label,
	value,
	min,
	max,
	scale = 1,
	onValue,
}: {
	readonly id: string;
	readonly label: string;
	readonly value: number;
	readonly min: number;
	readonly max: number;
	/** Shown × scale (a factor read as a percentage). */
	readonly scale?: number;
	readonly onValue: (value: number) => void;
}) {
	const shown = String(Math.round(value * scale * 10) / 10);
	const [raw, setRaw] = useState<string | null>(null);
	const parsed = Number((raw ?? shown).replace(",", "."));
	const invalid = raw !== null && (!Number.isFinite(parsed) || parsed < min || parsed > max);
	return (
		<div className="space-y-1">
			<Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
				{label}
			</Label>
			<Input
				id={id}
				inputMode="decimal"
				value={raw ?? shown}
				aria-invalid={invalid}
				onChange={(event) => {
					setRaw(event.target.value);
					const next = Number(event.target.value.replace(",", "."));
					if (event.target.value.trim() !== "" && Number.isFinite(next) && next >= min && next <= max) onValue(next / scale);
				}}
				onBlur={() => setRaw(null)}
				className="h-8 w-24 text-xs tabular-nums"
			/>
		</div>
	);
}

/** Where a scenario's range comes from today, and how close the better source is. */
function SourceRow({ scenario, text }: { readonly scenario: TimeScenario; readonly text: string }) {
	const { t } = useTranslation(["tasks"]);
	return (
		<li className="flex items-start gap-2 text-xs">
			<span className={cn("mt-1 size-2 shrink-0 rounded-full", SCENARIO_COLOR[scenario])} aria-hidden />
			<span>
				<span className="font-medium text-foreground">{t(`tasks:timeRanges.scenario.${scenario}`)}</span>
				<span className="text-muted-foreground"> · {text}</span>
			</span>
		</li>
	);
}

export function TimeEstimatesSettings({
	project,
	settings,
	setSettings,
}: {
	readonly project: Project;
	readonly settings: ProjectSettings;
	readonly setSettings: React.Dispatch<React.SetStateAction<ProjectSettings>>;
}) {
	const { t } = useTranslation(["settings", "tasks"]);
	const raw = settings.timeEstimates;
	const resolved = useMemo(() => resolveTimeSettings(raw), [raw]);
	const tasks = useTaskStore((s) => s.tasks);
	const history = useMemo(
		() => buildTimeHistory(tasks.filter((task) => task.projectId === project.id), resolved),
		[tasks, project.id, resolved],
	);
	const server = project.remote !== undefined;
	const organizationAllows = useDeclareTimeAllowed(project.id);

	const update = (patch: Partial<TimeEstimateSettings>) =>
		setSettings((previous) => ({ ...previous, timeEstimates: { ...(previous.timeEstimates ?? {}), ...patch } }));
	const setScale = (index: number, pair: TimePair) => {
		const scale = { ...(raw?.manualScale ?? {}) };
		scale[`${SCALE_POINTS[index]}`] = pair;
		update({ manualScale: scale });
	};

	const count = (scenario: "agents" | "manual" | "mix") => history[scenario].length;
	const agentsText =
		count("agents") >= MIN_SAMPLES
			? t(`${BASE}.sources.measured`, { count: count("agents") })
			: t(`${BASE}.sources.agentsWaiting`, { count: count("agents"), needed: MIN_SAMPLES });
	const manualText =
		count("manual") >= MIN_SAMPLES
			? t(`${BASE}.sources.logged`, { count: count("manual") })
			: t(resolved.customScale ? `${BASE}.sources.scale` : `${BASE}.sources.startingScale`, {
					count: count("manual"),
					needed: MIN_SAMPLES,
				});
	const mixText =
		count("mix") >= MIN_SAMPLES
			? t(`${BASE}.sources.declared`, { count: count("mix") })
			: t(`${BASE}.sources.factor`, { count: count("mix"), needed: MIN_SAMPLES });

	return (
		<div className="space-y-8">
			<SwitchRow
				id="time-estimates-enabled"
				label={t(`${BASE}.enabled`)}
				description={t(`${BASE}.enabledHelp`)}
				checked={resolved.enabled}
				onCheckedChange={(checked) => update({ enabled: checked })}
			/>

			<SettingsGroup title={t(`${BASE}.sources.title`)} description={t(`${BASE}.sources.help`)}>
				<ul className="space-y-1.5 rounded-lg border border-border bg-card/40 p-3" data-testid="time-sources">
					<SourceRow scenario="agents" text={agentsText} />
					<SourceRow scenario="mix" text={mixText} />
					<SourceRow scenario="manual" text={manualText} />
				</ul>
			</SettingsGroup>

			<SettingsGroup title={t(`${BASE}.scale.title`)} description={t(`${BASE}.scale.help`)}>
				<ScaleEditor
					projectId={project.id}
					scale={resolved.manualScale}
					defaults={DEFAULT_SCALE}
					custom={resolved.customScale}
					onChange={setScale}
					onReset={() => update({ manualScale: undefined })}
				/>
			</SettingsGroup>

			<SettingsGroup title={t(`${BASE}.mix.title`)} description={t(`${BASE}.mix.help`)}>
				<div className="flex flex-wrap items-end gap-3">
					<NumberField
						id="time-mix-low"
						label={t(`${BASE}.mix.low`)}
						value={resolved.mixFactor[0]}
						min={10}
						max={300}
						scale={100}
						onValue={(value) => update({ mixFactor: [value, Math.max(value, resolved.mixFactor[1])] })}
					/>
					<NumberField
						id="time-mix-high"
						label={t(`${BASE}.mix.high`)}
						value={resolved.mixFactor[1]}
						min={10}
						max={300}
						scale={100}
						onValue={(value) => update({ mixFactor: [Math.min(value, resolved.mixFactor[0]), value] })}
					/>
				</div>
				<p className="text-[11px] text-muted-foreground">{t(`${BASE}.mix.why`)}</p>
			</SettingsGroup>

			<SettingsGroup title={t(`${BASE}.work.title`)} description={t(`${BASE}.work.help`)}>
				<div className="flex flex-wrap items-end gap-3">
					<NumberField
						id="time-review-low"
						label={t(`${BASE}.work.reviewLow`)}
						value={resolved.reviewMinutes[0]}
						min={1}
						max={480}
						onValue={(value) => update({ reviewMinutes: [value, Math.max(value, resolved.reviewMinutes[1])] })}
					/>
					<NumberField
						id="time-review-high"
						label={t(`${BASE}.work.reviewHigh`)}
						value={resolved.reviewMinutes[1]}
						min={1}
						max={480}
						onValue={(value) => update({ reviewMinutes: [Math.min(value, resolved.reviewMinutes[0]), value] })}
					/>
					<NumberField
						id="time-hours-per-day"
						label={t(`${BASE}.work.hoursPerDay`)}
						value={resolved.hoursPerDay}
						min={1}
						max={24}
						onValue={(value) => update({ hoursPerDay: value })}
					/>
				</div>
			</SettingsGroup>

			<SettingsGroup title={t(`${BASE}.declare.title`)} description={t(`${BASE}.declare.help`)}>
				{server ? (
					<p className="text-xs text-foreground" data-testid="declare-server">
						{t(organizationAllows ? `${BASE}.declare.serverOn` : `${BASE}.declare.serverOff`)}
					</p>
				) : (
					<SwitchRow
						id="time-declare"
						label={t(`${BASE}.declare.label`)}
						checked={resolved.declareTime}
						onCheckedChange={(checked) => update({ declareTime: checked })}
					/>
				)}
				<ul className="space-y-1 rounded-lg border border-border p-3 text-xs text-muted-foreground">
					{(["optional", "anonymous", "brackets", "aggregate", "never"] as const).map((key) => (
						<li key={key} className="flex items-start gap-2">
							<ShieldCheck className="mt-px size-3.5 shrink-0 text-success" aria-hidden />
							{t(`${BASE}.declare.privacy.${key}`)}
						</li>
					))}
				</ul>
			</SettingsGroup>
		</div>
	);
}
