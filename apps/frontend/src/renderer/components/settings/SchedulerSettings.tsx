import { AlertCircle, Play, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings } from "../../../shared/types";
import { useProjectStore } from "../../stores/project-store";
import { Button } from "../ui/button";
import { confirmAction } from "../ui/confirm-dialog";
import { draftOf, emptyDraft, ruleInput } from "./integrations/automation-draft";
import { ChainsProgress } from "./scheduler/ChainsProgress";
import { CronReference } from "./scheduler/CronReference";
import { type EditorState, ScheduleEditor } from "./scheduler/ScheduleEditor";
import { SchedulerEngine } from "./scheduler/SchedulerEngine";
import { ScheduleList } from "./scheduler/ScheduleList";
import { type ScheduleRow, useSchedules } from "./scheduler/useSchedules";
import { SettingsSection } from "./SettingsSection";

interface SchedulerSettingsProps {
	readonly settings: AppSettings;
	readonly onSettingsChange: (settings: AppSettings) => void;
}

/**
 * Settings › Planner: the scheduled tasks of every project in one place.
 * A scheduled task is a `schedule` automation rule of its project (days and a
 * time, or a cron expression; optionally a chain of cards that start one
 * after the other); this page reads, adds, edits, pauses and deletes them,
 * shows the chains' progress, and drives this computer's scheduler. See
 * docs/architecture/automations.md.
 */
export function SchedulerSettings({ settings, onSettingsChange }: SchedulerSettingsProps) {
	const { t } = useTranslation("settings");
	const selectedProjectId = useProjectStore((s) => s.selectedProjectId);
	const { projects, rows, failed, loaded, save, remove } = useSchedules();
	const [editing, setEditing] = useState<EditorState | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const defaultProject = () =>
		(projects.find((project) => project.id === selectedProjectId) ?? projects[0])?.id ?? "";

	const startNew = (cron?: string) =>
		setEditing({
			isNew: true,
			projectId: defaultProject(),
			mode: cron ? "cron" : "days",
			draft: { ...emptyDraft(), type: "schedule", cron: cron ?? "" },
		});

	const pickCron = (cron: string) => {
		if (!editing) {
			startNew(cron);
			return;
		}
		setEditing({ ...editing, mode: "cron", draft: { ...editing.draft, cron } });
	};

	const edit = (row: ScheduleRow) => {
		const draft = draftOf(row.rule);
		setEditing({
			isNew: false,
			projectId: row.project.id,
			mode: row.rule.trigger.cron !== undefined ? "cron" : "days",
			draft,
		});
	};

	const run = async (action: () => Promise<string | null>) => {
		setBusy(true);
		try {
			const failure = await action();
			setError(failure === null ? null : failure || t("automations.unknownError"));
			return failure === null;
		} finally {
			setBusy(false);
		}
	};

	const saveEditing = async (value: EditorState) => {
		const draft = {
			...value.draft,
			cron: value.mode === "cron" ? value.draft.cron.trim() : "",
		};
		if (await run(() => save(value.projectId, ruleInput(draft)))) setEditing(null);
	};

	const toggle = (row: ScheduleRow, enabled: boolean) =>
		void run(() => save(row.project.id, { ...ruleInput(draftOf(row.rule)), enabled }));

	const confirmDelete = async (row: ScheduleRow) => {
		const confirmed = await confirmAction({
			title: t("planner.list.confirmDelete.title", { name: row.rule.name }),
			description: t("planner.list.confirmDelete.description", { project: row.project.name }),
			destructive: true,
		});
		if (confirmed) await run(() => remove(row.project.id, row.rule.id));
	};

	return (
		<SettingsSection title={t("planner.title")} description={t("planner.description")}>
			<div className="space-y-8">
				<SchedulerEngine settings={settings} onSettingsChange={onSettingsChange} />

				<section className="space-y-3" aria-labelledby="planner-list-title">
					<div className="flex items-center justify-between gap-3">
						<h4 id="planner-list-title" className="flex items-center gap-2 text-sm font-semibold">
							<Play className="h-4 w-4 text-primary" />
							{t("planner.list.title")}
						</h4>
						<Button
							type="button"
							size="sm"
							onClick={() => startNew()}
							disabled={editing !== null || projects.length === 0}
						>
							<Plus className="mr-1 h-4 w-4" />
							{t("planner.list.add")}
						</Button>
					</div>

					{error !== null && (
						<div
							role="alert"
							className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
						>
							<AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
							<span>{error}</span>
						</div>
					)}
					{failed.map(({ project, error: reason }) => (
						<p key={project.id} role="alert" className="text-xs text-destructive">
							{t("planner.list.loadFailed", {
								project: project.name,
								error: reason || t("automations.unknownError"),
							})}
						</p>
					))}

					{editing && (
						<ScheduleEditor
							value={editing}
							projects={projects}
							busy={busy}
							onChange={setEditing}
							onSave={() => void saveEditing(editing)}
							onCancel={() => setEditing(null)}
						/>
					)}

					{projects.length === 0 ? (
						<p className="text-sm text-muted-foreground">{t("planner.list.noProject")}</p>
					) : rows.length > 0 ? (
						<ScheduleList
							rows={rows}
							editing={editing !== null}
							onToggle={toggle}
							onEdit={edit}
							onDelete={(row) => void confirmDelete(row)}
						/>
					) : (
						loaded && !editing && <p className="text-sm text-muted-foreground">{t("planner.list.empty")}</p>
					)}
				</section>

				<ChainsProgress rows={rows} />

				<CronReference onUse={pickCron} />
			</div>
		</SettingsSection>
	);
}
