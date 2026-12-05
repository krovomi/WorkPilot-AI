/**
 * Settings › Planner, the scheduler of this computer: whether it starts with
 * the app, how often it looks at the clock (saved with the settings, read
 * again by the main process at each check), and its live state with Start and
 * Stop. A team project's scheduled tasks are the server's, which runs them
 * whatever this switch says.
 */
import { CalendarClock, Play, Square } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AppSettings, IPCResult, SchedulerStatus } from "../../../../shared/types";
import {
	CHECK_SECONDS_MAX,
	CHECK_SECONDS_MIN,
	CHECK_SECONDS_STEP,
	schedulerAutoStart,
	schedulerCheckSeconds,
} from "../../../../shared/utils/scheduler-settings";
import { formatAppTime } from "../../../lib/date-format";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import { Switch } from "../../ui/switch";

/** How often the page reads the scheduler's state while it is open. */
export const STATUS_POLL_MS = 5_000;

interface SchedulerEngineProps {
	readonly settings: AppSettings;
	readonly onSettingsChange: (settings: AppSettings) => void;
}

export function SchedulerEngine({ settings, onSettingsChange }: SchedulerEngineProps) {
	const { t } = useTranslation("settings");
	const [status, setStatus] = useState<SchedulerStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const autoStart = schedulerAutoStart(settings.schedulerAutoStart);
	const checkSeconds = schedulerCheckSeconds(settings.schedulerCheckSeconds);

	const apply = useCallback((result: IPCResult<SchedulerStatus>) => {
		if (result.success && result.data) {
			setStatus(result.data);
			setError(null);
		} else {
			setError(result.error ?? "");
		}
	}, []);

	useEffect(() => {
		const read = async () => apply(await window.electronAPI.automations.schedulerStatus());
		void read();
		const timer = setInterval(() => void read(), STATUS_POLL_MS);
		return () => clearInterval(timer);
	}, [apply]);

	const toggleRunning = async () => {
		setBusy(true);
		try {
			apply(
				await (status?.running
					? window.electronAPI.automations.stopScheduler()
					: window.electronAPI.automations.startScheduler()),
			);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="space-y-4" aria-labelledby="planner-engine-title">
			<div>
				<h4 id="planner-engine-title" className="flex items-center gap-2 text-sm font-semibold">
					<CalendarClock className="h-4 w-4 text-primary" />
					{t("planner.engine.title")}
				</h4>
				<p className="text-xs text-muted-foreground">{t("planner.engine.description")}</p>
			</div>

			<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
				<div className="min-w-0 space-y-0.5" aria-live="polite">
					<p className="flex items-center gap-2 text-sm font-medium">
						<span
							aria-hidden="true"
							className={
								status?.running
									? "h-2 w-2 rounded-full bg-success"
									: "h-2 w-2 rounded-full bg-muted-foreground/50"
							}
						/>
						{status === null
							? t("planner.engine.reading")
							: status.running
								? t("planner.engine.running")
								: t("planner.engine.stopped")}
					</p>
					{status?.running && (
						<p className="text-xs text-muted-foreground">
							{status.lastCheckAt
								? t("planner.engine.lastCheck", { at: formatAppTime(status.lastCheckAt) })
								: t("planner.engine.noCheckYet")}
							{status.nextCheckAt && (
								<>
									{" · "}
									{t("planner.engine.nextCheck", { at: formatAppTime(status.nextCheckAt) })}
								</>
							)}
						</p>
					)}
					{status && !status.running && (
						<p className="text-xs text-warning">{t("planner.engine.stoppedWarning")}</p>
					)}
				</div>
				<Button
					type="button"
					size="sm"
					variant={status?.running ? "outline" : "default"}
					onClick={() => void toggleRunning()}
					disabled={busy || status === null}
				>
					{status?.running ? (
						<>
							<Square className="mr-1 h-3.5 w-3.5" />
							{t("planner.engine.stop")}
						</>
					) : (
						<>
							<Play className="mr-1 h-3.5 w-3.5" />
							{t("planner.engine.start")}
						</>
					)}
				</Button>
			</div>

			{error !== null && (
				<p role="alert" className="text-xs text-destructive">
					{t("planner.engine.statusError", { error })}
				</p>
			)}

			<div className="flex items-center justify-between gap-4 rounded-lg border border-border p-3">
				<div>
					<Label htmlFor="planner-autostart" className="text-sm font-medium">
						{t("planner.engine.autoStart.label")}
					</Label>
					<p className="text-xs text-muted-foreground">
						{t("planner.engine.autoStart.description")}
					</p>
				</div>
				<Switch
					id="planner-autostart"
					checked={autoStart}
					onCheckedChange={(on) => onSettingsChange({ ...settings, schedulerAutoStart: on })}
				/>
			</div>

			<div className="space-y-1">
				<div className="flex items-center justify-between">
					<Label htmlFor="planner-check-interval" className="text-xs font-medium text-muted-foreground">
						{t("planner.engine.checkInterval.label")}
					</Label>
					<span className="font-mono text-xs tabular-nums text-foreground">
						{t("planner.engine.checkInterval.value", { seconds: checkSeconds })}
					</span>
				</div>
				<input
					id="planner-check-interval"
					type="range"
					min={CHECK_SECONDS_MIN}
					max={CHECK_SECONDS_MAX}
					step={CHECK_SECONDS_STEP}
					value={checkSeconds}
					onChange={(e) =>
						onSettingsChange({ ...settings, schedulerCheckSeconds: Number(e.target.value) })
					}
					className="w-full accent-primary"
				/>
				<p className="text-3xs text-muted-foreground">
					{t("planner.engine.checkInterval.description")}
				</p>
			</div>
		</section>
	);
}
