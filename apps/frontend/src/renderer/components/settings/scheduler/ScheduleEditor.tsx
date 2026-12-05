/**
 * Settings › Planner, the form of one scheduled task: in which project, when
 * (days and a time, or a cron expression, with its next slots), the card it
 * creates, the cards that follow it in a chain, and how they run. It saves a
 * `schedule` automation rule of the project; the main process checks it again.
 */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Project, TaskKind } from "../../../../shared/types";
import { TASK_KINDS } from "../../../../shared/types/task";
import { CRON_MAX_LENGTH, parseCron } from "../../../../shared/utils/cron";
import { formatAppDateTime } from "../../../lib/date-format";
import { Button } from "../../ui/button";
import { TimeField } from "../../ui/date-fields";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { NativeSelect } from "../../ui/native-select";
import { Separator } from "../../ui/separator";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import { type Draft, WEEKDAYS } from "../integrations/automation-draft";
import { dayName, daysToCron, nextSlots, SHORT } from "./schedule-text";

/** Cards that may follow the first one (the main process holds the same limit). */
export const MAX_FOLLOWING_CARDS = 9;
const PREVIEW_SLOTS = 3;

export interface EditorState {
	/** Set for a new task; a saved one stays in its project. */
	isNew: boolean;
	projectId: string;
	mode: "days" | "cron";
	draft: Draft;
}

interface ScheduleEditorProps {
	readonly value: EditorState;
	readonly projects: readonly Project[];
	readonly busy: boolean;
	readonly onChange: (value: EditorState) => void;
	readonly onSave: () => void;
	readonly onCancel: () => void;
}

/** The cron the editor stands for: the one typed, or the days and time as one. */
export function editorCron(value: EditorState): string {
	return value.mode === "cron"
		? value.draft.cron.trim()
		: daysToCron(value.draft.time, value.draft.days);
}

/** Whether the form can be saved: everything the main process asks for is there. */
export function editorComplete(value: EditorState): boolean {
	const { draft } = value;
	return (
		value.projectId !== "" &&
		draft.name.trim() !== "" &&
		draft.title.trim() !== "" &&
		draft.prompt.trim() !== "" &&
		parseCron(editorCron(value)) !== null &&
		draft.chain.every((step) => step.title.trim() !== "" && step.prompt.trim() !== "")
	);
}

export function ScheduleEditor({
	value,
	projects,
	busy,
	onChange,
	onSave,
	onCancel,
}: ScheduleEditorProps) {
	const { t } = useTranslation(["settings", "tasks"]);
	const { draft } = value;
	const set = (patch: Partial<Draft>) => onChange({ ...value, draft: { ...draft, ...patch } });
	const cron = editorCron(value);
	const cronValid = parseCron(cron) !== null;
	const slots = useMemo(() => nextSlots(cron, PREVIEW_SLOTS), [cron]);

	const setMode = (mode: EditorState["mode"]) => {
		if (mode === value.mode) return;
		// Days and a time become the same cron; a cron goes back to the form's days.
		onChange({
			...value,
			mode,
			draft: { ...draft, cron: mode === "cron" ? daysToCron(draft.time, draft.days) : "" },
		});
	};

	const setStep = (index: number, patch: { title?: string; prompt?: string }) =>
		set({ chain: draft.chain.map((step, i) => (i === index ? { ...step, ...patch } : step)) });

	const moveStep = (index: number, by: -1 | 1) => {
		const chain = [...draft.chain];
		const [step] = chain.splice(index, 1);
		chain.splice(index + by, 0, step);
		set({ chain });
	};

	return (
		<div className="space-y-4 rounded-lg border border-border p-4">
			<h5 className="text-sm font-semibold">
				{value.isNew
					? t("planner.editor.addTitle")
					: t("planner.editor.editTitle", { name: draft.name })}
			</h5>

			<div className="grid gap-4 sm:grid-cols-2">
				<div className="space-y-2">
					<Label htmlFor="planner-project">{t("planner.editor.project")}</Label>
					<NativeSelect
						id="planner-project"
						className="h-9 w-full px-3 text-sm"
						value={value.projectId}
						disabled={!value.isNew}
						onChange={(e) => onChange({ ...value, projectId: e.target.value })}
					>
						{projects.map((project) => (
							<option key={project.id} value={project.id}>
								{project.name}
							</option>
						))}
					</NativeSelect>
				</div>
				<div className="space-y-2">
					<Label htmlFor="planner-name">{t("planner.editor.name")}</Label>
					<Input
						id="planner-name"
						value={draft.name}
						maxLength={80}
						onChange={(e) => set({ name: e.target.value })}
					/>
				</div>
			</div>

			<fieldset className="space-y-3">
				<legend className="text-sm font-medium">{t("planner.editor.when")}</legend>
				<div className="flex gap-1">
					{(["days", "cron"] as const).map((mode) => (
						<Button
							key={mode}
							type="button"
							size="sm"
							variant={value.mode === mode ? "default" : "outline"}
							aria-pressed={value.mode === mode}
							onClick={() => setMode(mode)}
						>
							{t(`planner.editor.modes.${mode}`)}
						</Button>
					))}
				</div>

				{value.mode === "cron" ? (
					<div className="space-y-2">
						<Label htmlFor="planner-cron">{t("planner.editor.cron")}</Label>
						<Input
							id="planner-cron"
							className="font-mono"
							value={draft.cron}
							maxLength={CRON_MAX_LENGTH}
							aria-invalid={!cronValid}
							aria-describedby="planner-cron-help"
							onChange={(e) => set({ cron: e.target.value })}
						/>
						<p
							id="planner-cron-help"
							className={cronValid ? "text-xs text-muted-foreground" : "text-xs text-destructive"}
						>
							{cronValid ? t("planner.editor.cronHelp") : t("planner.editor.cronInvalid")}
						</p>
					</div>
				) : (
					<div className="flex flex-wrap items-end gap-4">
						<div className="space-y-2">
							<Label htmlFor="planner-time">{t("automations.fields.time")}</Label>
							<TimeField
								id="planner-time"
								value={draft.time}
								onValueChange={(time) => set({ time })}
							/>
						</div>
						<fieldset className="space-y-2">
							<legend className="text-sm font-medium">{t("automations.fields.days")}</legend>
							<div className="flex flex-wrap gap-1">
								{WEEKDAYS.map((day) => {
									const on = draft.days.includes(day);
									return (
										<Button
											key={day}
											type="button"
											size="sm"
											variant={on ? "default" : "outline"}
											aria-pressed={on}
											onClick={() =>
												set({
													days: on ? draft.days.filter((d) => d !== day) : [...draft.days, day],
												})
											}
										>
											{dayName(day)}
										</Button>
									);
								})}
							</div>
						</fieldset>
					</div>
				)}

				<p className="text-xs text-muted-foreground" aria-live="polite">
					{slots.length > 0
						? t("planner.editor.nextRuns", {
								list: slots.map((slot) => formatAppDateTime(slot, SHORT)).join(" · "),
							})
						: cronValid
							? t("planner.editor.noNextRun")
							: ""}
				</p>
				<p className="text-3xs text-muted-foreground">{t("planner.editor.timeZone")}</p>
			</fieldset>

			<div className="space-y-2">
				<Label htmlFor="planner-title">{t("planner.editor.title")}</Label>
				<Input
					id="planner-title"
					value={draft.title}
					maxLength={200}
					onChange={(e) => set({ title: e.target.value })}
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="planner-prompt">{t("planner.editor.prompt")}</Label>
				<Textarea
					id="planner-prompt"
					value={draft.prompt}
					rows={3}
					onChange={(e) => set({ prompt: e.target.value })}
				/>
			</div>

			<fieldset className="space-y-3">
				<legend className="text-sm font-medium">{t("planner.editor.chain.title")}</legend>
				<p className="text-xs text-muted-foreground">{t("planner.editor.chain.description")}</p>
				<ol className="space-y-3">
					{draft.chain.map((step, index) => {
						const n = index + 2;
						return (
							<li key={`step-${n}`} className="space-y-2 rounded-md border border-border p-3">
								<div className="flex items-center justify-between gap-2">
									<span className="text-xs font-medium text-muted-foreground">
										{t("planner.editor.chain.step", { n })}
									</span>
									<div className="flex gap-1">
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={t("planner.editor.chain.moveUp", { n })}
											disabled={index === 0}
											onClick={() => moveStep(index, -1)}
										>
											<ArrowUp className="h-4 w-4" />
										</Button>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={t("planner.editor.chain.moveDown", { n })}
											disabled={index === draft.chain.length - 1}
											onClick={() => moveStep(index, 1)}
										>
											<ArrowDown className="h-4 w-4" />
										</Button>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={t("planner.editor.chain.remove", { n })}
											onClick={() => set({ chain: draft.chain.filter((_, i) => i !== index) })}
										>
											<Trash2 className="h-4 w-4" />
										</Button>
									</div>
								</div>
								<Input
									aria-label={t("planner.editor.chain.stepTitle", { n })}
									value={step.title}
									maxLength={200}
									onChange={(e) => setStep(index, { title: e.target.value })}
								/>
								<Textarea
									aria-label={t("planner.editor.chain.stepPrompt", { n })}
									value={step.prompt}
									rows={2}
									onChange={(e) => setStep(index, { prompt: e.target.value })}
								/>
							</li>
						);
					})}
				</ol>
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={draft.chain.length >= MAX_FOLLOWING_CARDS}
					onClick={() => set({ chain: [...draft.chain, { title: "", prompt: "" }] })}
				>
					<Plus className="mr-1 h-4 w-4" />
					{t("planner.editor.chain.add")}
				</Button>
				{draft.chain.length >= MAX_FOLLOWING_CARDS && (
					<p className="text-xs text-muted-foreground">
						{t("planner.editor.chain.max", { max: MAX_FOLLOWING_CARDS })}
					</p>
				)}
			</fieldset>

			<Separator />

			<div className="grid gap-4 sm:grid-cols-2">
				<div className="space-y-2">
					<Label htmlFor="planner-kind">{t("automations.fields.kind")}</Label>
					<NativeSelect
						id="planner-kind"
						className="h-9 w-full px-3 text-sm"
						value={draft.kind}
						onChange={(e) => set({ kind: e.target.value as TaskKind | "" })}
					>
						<option value="">{t("automations.kindAuto")}</option>
						{TASK_KINDS.map((kind) => (
							<option key={kind} value={kind}>
								{t(`tasks:kind.values.${kind}`)}
							</option>
						))}
					</NativeSelect>
				</div>
				<div className="space-y-2">
					<Label htmlFor="planner-cap">{t("automations.fields.dailyCap")}</Label>
					<Input
						id="planner-cap"
						type="number"
						min={1}
						max={20}
						value={draft.dailyCap}
						onChange={(e) => set({ dailyCap: Number.parseInt(e.target.value, 10) || 1 })}
						className="w-24"
					/>
				</div>
			</div>

			<div className="space-y-2">
				<div className="flex items-center justify-between gap-4">
					<Label htmlFor="planner-draft">{t("automations.fields.draft")}</Label>
					<Switch
						id="planner-draft"
						checked={draft.draft}
						onCheckedChange={(on) => set({ draft: on })}
					/>
				</div>
				<p className={draft.draft ? "text-xs text-muted-foreground" : "text-xs text-warning"}>
					{draft.chain.length > 0
						? t(draft.draft ? "planner.editor.chain.drafts" : "planner.editor.chain.starts")
						: t(draft.draft ? "automations.help.draft" : "automations.help.noDraft")}
				</p>
			</div>

			<div className="flex gap-2">
				<Button
					type="button"
					size="sm"
					onClick={onSave}
					disabled={busy || !editorComplete(value)}
				>
					{t("planner.editor.save")}
				</Button>
				<Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={busy}>
					{t("automations.cancel")}
				</Button>
			</div>
			{!editorComplete(value) && (
				<p className="text-xs text-muted-foreground">{t("planner.editor.incomplete")}</p>
			)}
		</div>
	);
}
