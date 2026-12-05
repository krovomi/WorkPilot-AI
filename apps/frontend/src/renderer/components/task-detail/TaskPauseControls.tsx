import { Info, Loader2, Pause, Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../../shared/types";
import { debugError } from "../../../shared/utils/debug-logger";
import {
	defaultEngineProvider,
	type EngineChangeScope,
	type EngineTrio,
	enginePhaseForPause,
	resolveTaskEngine,
	seedEngine,
} from "../../../shared/utils/task-engine";
import { useToast } from "../../hooks/use-toast";
import { useConfiguredProviders } from "../../hooks/useConfiguredProviders";
import { useSettingsStore } from "../../stores/settings-store";
import { EngineTrioPicker } from "../task-engine/EngineTrioPicker";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

interface TaskPauseControlsProps {
	task: Task;
	/** True once the pause flag is set on disk (task.metadata.paused.enabled). */
	isPaused?: boolean;
	/** True while the backend subprocess is still alive. */
	isRunning?: boolean;
	onPause?: (subtaskId?: string) => Promise<void>;
	/** Resume keeping the current provider (clears the flag + restarts). */
	onResumeSameProvider?: () => Promise<void>;
}

export function TaskPauseControls({
	task,
	isPaused = false,
	isRunning = false,
	onPause,
	onResumeSameProvider,
}: TaskPauseControlsProps) {
	const { t } = useTranslation(["tasks", "settings", "common"]);
	const { toast } = useToast();
	const settings = useSettingsStore((s) => s.settings);

	const [isLoading, setIsLoading] = useState(false);
	const [isResuming, setIsResuming] = useState(false);
	// The phase the task stopped in, as the engine names it: the change
	// applies from there on, the phases already behind it keep their history.
	const resumePhase = enginePhaseForPause(
		task.metadata?.paused?.paused_phase || task.executionProgress?.phase,
	);
	const initialTrio = useMemo((): EngineTrio => {
		const engine = resolveTaskEngine(
			task.metadata,
			seedEngine(
				settings,
				task.metadata?.provider || defaultEngineProvider(settings),
			),
		);
		return engine[resumePhase];
	}, [task.metadata, settings, resumePhase]);
	const [trio, setTrio] = useState<EngineTrio>(initialTrio);
	const [onlyThisPhase, setOnlyThisPhase] = useState(false);
	const [modelReady, setModelReady] = useState(false);

	// The task has finished its current step and the process exited — only then
	// can the user actually switch and resume. While it is still running, the
	// pause is "in flight" (finishing the current step).
	const isFullyPaused = isPaused && !isRunning;
	const { providers, loading: providersLoading } =
		useConfiguredProviders(isFullyPaused);
	const selectionKey = `${task.id}:${isFullyPaused}`;
	const previousSelectionKey = useRef(selectionKey);
	useEffect(() => {
		if (previousSelectionKey.current !== selectionKey) {
			previousSelectionKey.current = selectionKey;
			setTrio(initialTrio);
			setOnlyThisPhase(false);
		}
	}, [selectionKey, initialTrio]);

	const onTrioChange = useCallback((next: EngineTrio) => setTrio(next), []);

	const handlePause = useCallback(async () => {
		setIsLoading(true);
		try {
			await onPause?.();
			toast({
				title: t("tasks:modal.actions.pauseRequestedTitle", "Pause demandée"),
				description: t(
					"tasks:modal.actions.pauseRequestedDesc",
					"La tâche s'arrêtera à la fin de l'étape en cours.",
				),
			});
		} catch (error) {
			toast({
				title: t(
					"tasks:modal.actions.pauseFailed",
					"Échec de la mise en pause",
				),
				description: String(error),
				variant: "destructive",
			});
		} finally {
			setIsLoading(false);
		}
	}, [onPause, toast, t]);

	// The button is disabled until the picker has a usable model.
	const handleResumeWithProvider = useCallback(async () => {
		setIsResuming(true);
		const scope: EngineChangeScope = onlyThisPhase ? "phase" : "remaining";
		try {
			const res = await globalThis.electronAPI?.resumeTaskWithProvider?.(
				task.id,
				trio.provider,
				trio.model,
				trio.effort,
				scope,
			);
			if (res?.success) {
				toast({
					title: t("tasks:modal.actions.resumeWithProviderSuccessTitle", {
						provider: trio.provider,
					}),
					description: t("tasks:modal.actions.resumeWithProviderSuccessDesc"),
				});
			} else {
				toast({
					title: t("tasks:modal.actions.resumeWithProviderErrorTitle"),
					description: res?.error || t("common:errors.unknownError"),
					variant: "destructive",
				});
			}
		} catch (error) {
			debugError("[TaskPauseControls] resumeTaskWithProvider failed", error);
			toast({
				title: t("tasks:modal.actions.resumeWithProviderErrorTitle"),
				description: error instanceof Error ? error.message : String(error),
				variant: "destructive",
			});
		} finally {
			setIsResuming(false);
		}
	}, [task.id, trio, onlyThisPhase, toast, t]);

	return (
		<div className="overflow-hidden rounded-lg border bg-muted/20">
			{/* State 1 — running, not paused: slim action bar */}
			{!isPaused && (
				<div className="flex items-center gap-3 px-3.5 py-2.5">
					<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
						<RotateCcw className="h-4 w-4" />
					</div>
					<div className="flex min-w-0 flex-1 items-center gap-1.5">
						<span className="truncate text-sm font-medium">
							{t("tasks:modal.actions.providerSwitch")}
						</span>
						<Tooltip>
							<TooltipTrigger asChild>
								<button
									type="button"
									aria-label={t(
										"tasks:modal.actions.providerSwitchInfoAria",
										"Détails",
									)}
									className="inline-flex shrink-0 text-muted-foreground/70 transition-colors hover:text-foreground"
								>
									<Info className="h-3.5 w-3.5" />
								</button>
							</TooltipTrigger>
							<TooltipContent className="max-w-xs">
								{t("tasks:modal.actions.providerSwitchDesc")}
							</TooltipContent>
						</Tooltip>
					</div>
					<Tooltip>
						<TooltipTrigger asChild>
							<span className="shrink-0">
								<Button
									variant="outline"
									size="sm"
									onClick={handlePause}
									disabled={isLoading || !isRunning}
									aria-label={t("tasks:modal.actions.pauseToSwitch")}
								>
									{isLoading ? (
										<Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
									) : (
										<RotateCcw className="mr-1.5 h-3.5 w-3.5" />
									)}
									{t(
										"tasks:modal.actions.pauseToSwitchShort",
										"Mettre en pause",
									)}
								</Button>
							</span>
						</TooltipTrigger>
						<TooltipContent>
							{isRunning
								? t("tasks:modal.actions.pauseToSwitchTooltip")
								: t("tasks:modal.actions.pauseUnavailableTooltip")}
						</TooltipContent>
					</Tooltip>
				</div>
			)}

			{/* State 2 — pause requested but the step is still finishing */}
			{isPaused && isRunning && (
				<div className="flex items-center gap-3 px-3.5 py-2.5">
					<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/10 text-warning">
						<Loader2 className="h-4 w-4 animate-spin" />
					</div>
					<div className="min-w-0 flex-1">
						<div className="text-sm font-medium">
							{t("tasks:modal.actions.providerSwitch")}
						</div>
						<div className="text-xs text-muted-foreground">
							{t(
								"tasks:modal.actions.pausingInProgress",
								"Pause en cours… fin de l'étape en cours",
							)}
						</div>
					</div>
				</div>
			)}

			{/* State 3 — fully paused: choose provider + model and resume */}
			{isFullyPaused && (
				<div className="space-y-3 px-3.5 py-3">
					<div className="flex items-center gap-3">
						<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
							<Pause className="h-4 w-4" />
						</div>
						<div className="min-w-0 flex-1">
							<div className="text-sm font-medium">
								{t("tasks:modal.actions.providerSwitchPaused")}
								<div className="break-words text-sm" title={task.title}>
									{task.title || task.id}
								</div>
							</div>
							<div className="text-xs text-muted-foreground">
								{t("tasks:modal.actions.providerSwitchPausedDesc")}
							</div>
						</div>
					</div>

					{providersLoading && providers.length === 0 ? (
						<div className="flex items-center gap-2 text-sm text-muted-foreground">
							<Loader2 className="h-4 w-4 animate-spin" />
							<span>{t("tasks:modal.actions.loadingProviders")}</span>
						</div>
					) : providers.length === 0 ? (
						<div className="text-xs text-muted-foreground">
							{t("tasks:modal.actions.noConfiguredProviders")}
						</div>
					) : (
						<div className="space-y-2">
							<EngineTrioPicker
								value={trio}
								onChange={onTrioChange}
								providers={providers}
								idPrefix={`resume-${task.id}`}
								onReadyChange={setModelReady}
							/>
							<label
								htmlFor={`resume-${task.id}-only-phase`}
								className="flex cursor-pointer items-start gap-2 text-xs text-muted-foreground"
							>
								<Checkbox
									id={`resume-${task.id}-only-phase`}
									checked={onlyThisPhase}
									onCheckedChange={(checked) =>
										setOnlyThisPhase(checked === true)
									}
									className="mt-0.5"
								/>
								<span>
									{t("tasks:engine.onlyResumedPhase", {
										phase: t(
											`settings:agentProfile.phases.${resumePhase}.label`,
										),
									})}
								</span>
							</label>
						</div>
					)}

					<div className="flex items-center gap-2">
						{onResumeSameProvider && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => {
									setIsResuming(true);
									onResumeSameProvider().finally(() => setIsResuming(false));
								}}
								disabled={isResuming}
								className="flex-1"
							>
								{t(
									"tasks:modal.actions.resumeSameProvider",
									"Reprendre sans changer de LLM",
								)}
							</Button>
						)}
						<Button
							variant="default"
							size="sm"
							onClick={handleResumeWithProvider}
							disabled={
								isResuming ||
								!modelReady ||
								!providers.some((p) => p.name === trio.provider)
							}
							className="flex-1"
						>
							{isResuming ? (
								<Loader2 className="mr-2 h-4 w-4 animate-spin" />
							) : (
								<Play className="mr-2 h-4 w-4" />
							)}
							{t(
								"tasks:modal.actions.resumeWithChosenLlm",
								"Reprendre avec ce LLM",
							)}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}
