import { AnimatePresence, motion } from "motion/react";
import { type MouseEvent, memo, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveOverallProgress } from "../../shared/progress";
import type { ExecutionPhase, Subtask, TaskLogs } from "../../shared/types";
import { calculateProgress, cn, getDisplayProgress } from "../lib/utils";

interface PhaseProgressIndicatorProps {
	phase?: ExecutionPhase;
	subtasks: Subtask[];
	phaseLogs?: TaskLogs | null;
	/**
	 * Progression **interne à la phase** (0-100) émise par le backend : 15 veut
	 * dire « 15% de la phase de planification », PAS 15% de la tâche. Elle ne
	 * s'affiche jamais telle quelle — c'est ce qui faisait lire 15% sur la
	 * carte et 3% dans la pop-in pour la même tâche au même instant. Elle sert
	 * uniquement de repli pour reconstituer la progression globale quand le
	 * backend n'en a pas émis. Voir resolveOverallProgress.
	 */
	phaseProgress?: number;
	/**
	 * Progression temps réel pondérée par phase (0-100) émise par le backend.
	 * Pendant une exécution active, elle prime sur l'avancement par sous-tâches
	 * (qui ne bouge qu'au passage d'une sous-tâche à « completed » et paraît
	 * donc figé). Voir getDisplayProgress.
	 */
	overallProgress?: number;
	isStuck?: boolean;
	isRunning?: boolean;
	/**
	 * Indique qu'une phase d'exécution est active (in_progress OU ai_review).
	 * Contrairement à `isRunning` (limité à in_progress), ce flag couvre aussi
	 * la revue QA, ce qui permet de privilégier `overallProgress` plutôt que
	 * l'avancement par sous-tâches (figé à ce moment-là). Voir getDisplayProgress.
	 * Repli sur `isRunning` quand non fourni.
	 */
	hasActiveExecution?: boolean;
	/** True when the task has finished its whole pipeline (terminal state) → the
	 * bar reads 100% regardless of a lagging subtask count. See
	 * isTaskEffectivelyComplete. */
	isComplete?: boolean;
	className?: string;
	/** Called when the user clicks the completed Plan pill to view the implementation plan */
	onPlanClick?: () => void;
}

// Phase display configuration (colors only - labels are translated)
const PHASE_COLORS: Record<ExecutionPhase, { color: string; bgColor: string }> =
	{
		idle: { color: "bg-muted-foreground", bgColor: "bg-muted" },
		planning: { color: "bg-warning", bgColor: "bg-warning/20" },
		coding: { color: "bg-info", bgColor: "bg-info/20" },
		rate_limit_paused: { color: "bg-orange-500", bgColor: "bg-orange-500/20" },
		auth_failure_paused: { color: "bg-destructive", bgColor: "bg-destructive/20" },
		qa_review: { color: "bg-purple-500", bgColor: "bg-purple-500/20" },
		qa_fixing: { color: "bg-orange-500", bgColor: "bg-orange-500/20" },
		complete: { color: "bg-success", bgColor: "bg-success/20" },
		failed: { color: "bg-destructive", bgColor: "bg-destructive/20" },
	};

// Phase label translation keys
const PHASE_LABEL_KEYS: Record<ExecutionPhase, string> = {
	idle: "execution.phases.idle",
	planning: "execution.phases.planning",
	coding: "execution.phases.coding",
	rate_limit_paused: "execution.phases.rate_limit_paused",
	auth_failure_paused: "execution.phases.auth_failure_paused",
	qa_review: "execution.phases.reviewing",
	qa_fixing: "execution.phases.fixing",
	complete: "execution.phases.complete",
	failed: "execution.phases.failed",
};

/** The `tasks` key of an execution phase's label ("Planification", "Révision"…). */
export function executionPhaseLabelKey(phase: ExecutionPhase): string {
	return PHASE_LABEL_KEYS[phase] ?? PHASE_LABEL_KEYS.idle;
}

/**
 * Smart progress indicator that adapts based on execution phase:
 * - Planning/Validation: Shows animated activity bar with entry count
 * - Coding: Shows subtask-based percentage progress
 * - Stuck: Shows warning state with interrupted animation
 *
 * Performance: Uses IntersectionObserver to pause animations when not visible
 */
export const PhaseProgressIndicator = memo(function PhaseProgressIndicator({
	phase: rawPhase,
	subtasks,
	phaseLogs,
	phaseProgress,
	overallProgress,
	isStuck = false,
	isRunning = false,
	hasActiveExecution,
	isComplete,
	className,
	onPlanClick,
}: PhaseProgressIndicatorProps) {
	const { t } = useTranslation("tasks");
	const phase = rawPhase || "idle";
	const containerRef = useRef<HTMLDivElement>(null);
	const [isVisible, setIsVisible] = useState(true);
	const prevVisibleRef = useRef(true);

	// Use IntersectionObserver to pause animations when component is not visible
	useEffect(() => {
		const element = containerRef.current;
		if (!element) return;

		const observer = new IntersectionObserver(
			([entry]) => {
				const nowVisible = entry.isIntersecting;

				if (prevVisibleRef.current !== nowVisible && globalThis.DEBUG) {
					// noop
				}

				prevVisibleRef.current = nowVisible;
				setIsVisible(nowVisible);
			},
			{ threshold: 0.1 },
		);

		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	// Only animate when visible and running
	const shouldAnimate = isVisible && isRunning && !isStuck;

	// Avancement par sous-tâches (completed OU blocked comptent comme faites, cf.
	// calculateProgress) — c'est le travail réel, identique à la pop-in de détail.
	const totalSubtasks = subtasks.length;
	const subtaskProgress = calculateProgress(subtasks);

	// Dès qu'il y a des sous-tâches, on affiche leur avancement réel (cohérent
	// avec la pop-in) ; sans sous-tâches (spec/planning), repli sur la
	// progression de phase. Voir getDisplayProgress.
	const isExecutionActive = hasActiveExecution ?? isRunning;
	// Un seul pourcentage, pondéré par phase, partagé avec la pop-in de détail :
	// `phaseProgress` ne sert que de repli, converti dans la même échelle.
	const resolvedOverallProgress = resolveOverallProgress({
		phase: rawPhase,
		phaseProgress,
		overallProgress,
	});
	const displayProgress = getDisplayProgress(
		subtaskProgress,
		resolvedOverallProgress,
		isExecutionActive && !isStuck,
		totalSubtasks > 0,
		isComplete,
	);

	// Get log entry counts for activity indication
	const planningEntries = phaseLogs?.phases?.planning?.entries?.length || 0;
	const codingEntries = phaseLogs?.phases?.coding?.entries?.length || 0;
	const validationEntries = phaseLogs?.phases?.validation?.entries?.length || 0;

	// Determine which phase log to show activity for
	const getActivePhaseEntries = () => {
		if (phase === "planning") return planningEntries;
		if (phase === "qa_review" || phase === "qa_fixing")
			return validationEntries;
		return codingEntries;
	};

	// Determine if we should show indeterminate (activity) vs determinate (%) progress
	const isIndeterminatePhase =
		phase === "planning" || phase === "qa_review" || phase === "qa_fixing";
	// Show subtask progress whenever subtasks exist (stops pulsing animation when spec completes)
	const showSubtaskProgress = totalSubtasks > 0;

	const colors = PHASE_COLORS[phase] || PHASE_COLORS.idle;
	const phaseLabel = t(PHASE_LABEL_KEYS[phase] || PHASE_LABEL_KEYS.idle);
	const activeEntries = getActivePhaseEntries();

	// Determine the progress label to display
	let progressLabel: string;
	if (isStuck) {
		progressLabel = t("execution.labels.interrupted");
	} else if (showSubtaskProgress) {
		progressLabel = t("execution.labels.progress");
	} else {
		progressLabel = phaseLabel;
	}

	// Compact layout (kanban card): one row carries the phase flow, the subtask
	// dots and the figure; the bar sits right under it. Same information as the
	// former four stacked rows (label, bar, dots, steps), half the height, and it
	// wraps cleanly when the column is narrow.
	const showPhaseSteps = isRunning || phase !== "idle";
	let progressValue: React.ReactNode;
	if (showSubtaskProgress) {
		progressValue = `${displayProgress}%`;
	} else if (activeEntries > 0) {
		progressValue = (
			<span className="text-muted-foreground">
				{activeEntries}{" "}
				{activeEntries === 1
					? t("execution.labels.entry")
					: t("execution.labels.entries")}
			</span>
		);
	} else if (isRunning && isIndeterminatePhase && displayProgress > 0) {
		progressValue = `${displayProgress}%`;
	} else {
		progressValue = "—";
	}

	return (
		<div ref={containerRef} className={cn("space-y-1.5", className)}>
			<div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
				{showPhaseSteps ? (
					<PhaseStepsIndicator
						currentPhase={phase}
						isStuck={isStuck}
						isVisible={isVisible}
						onPlanClick={onPlanClick}
					/>
				) : (
					<span className="text-2xs text-muted-foreground">
						{progressLabel}
					</span>
				)}
				{/* The steps already name the phase; "interrupted" still needs words. */}
				{showPhaseSteps && isStuck && (
					<span className="text-2xs font-medium text-warning">
						{progressLabel}
					</span>
				)}
				{/* Activity dot for non-coding phases, only when no step pill already
				    pulses for the active phase. */}
				{!showPhaseSteps && isRunning && !isStuck && isIndeterminatePhase && (
					<motion.div
						className={cn("h-1.5 w-1.5 rounded-full", colors.color)}
						animate={
							shouldAnimate
								? {
										scale: [1, 1.5, 1],
										opacity: [1, 0.5, 1],
									}
								: { scale: 1, opacity: 1 }
						}
						transition={
							shouldAnimate
								? {
										duration: 1,
										repeat: Infinity,
										ease: "easeInOut",
									}
								: undefined
						}
					/>
				)}
				<div className="ml-auto flex items-center gap-2">
					{/* Subtask indicators (only show when subtasks exist) */}
					{totalSubtasks > 0 && (
						<div className="flex items-center gap-1">
							{subtasks.slice(0, 10).map((subtask, index) => {
								const isInProgress = subtask.status === "in_progress";
								const shouldPulse = isInProgress && isVisible;

								return (
									<motion.div
										key={subtask.id || `subtask-${index}`}
										className={cn(
											"h-1.5 w-1.5 rounded-full",
											subtask.status === "completed" && "bg-success",
											subtask.status === "blocked" && "bg-warning",
											isInProgress && "bg-info",
											subtask.status === "failed" && "bg-destructive",
											subtask.status === "pending" && "bg-muted-foreground/30",
										)}
										initial={{ scale: 0, opacity: 0 }}
										animate={{
											scale: 1,
											opacity: 1,
											...(shouldPulse && {
												boxShadow: [
													"0 0 0 0 rgba(var(--info), 0.4)",
													"0 0 0 4px rgba(var(--info), 0)",
												],
											}),
										}}
										transition={{
											scale: { delay: index * 0.03, duration: 0.2 },
											opacity: { delay: index * 0.03, duration: 0.2 },
											boxShadow: shouldPulse
												? { duration: 1, repeat: Infinity, ease: "easeOut" }
												: undefined,
										}}
										title={`${subtask.title || subtask.id}: ${subtask.status}`}
									/>
								);
							})}
							{totalSubtasks > 10 && (
								<span
									key="overflow-count"
									className="text-3xs text-muted-foreground font-medium"
								>
									+{totalSubtasks - 10}
								</span>
							)}
						</div>
					)}
					<span className="text-2xs font-medium tabular-nums text-foreground">
						{progressValue}
					</span>
				</div>
			</div>

			{/* Progress bar */}
			<div
				className={cn(
					"relative h-1 w-full overflow-hidden rounded-full",
					isStuck ? "bg-warning/20" : "bg-border",
				)}
			>
				<AnimatePresence mode="wait">
					{isStuck ? (
						// Stuck/Interrupted state - pulsing warning bar (only animate when visible)
						<motion.div
							key="stuck"
							className="absolute inset-0 bg-warning/40"
							initial={{ opacity: 0 }}
							animate={
								isVisible ? { opacity: [0.3, 0.6, 0.3] } : { opacity: 0.45 }
							}
							transition={
								isVisible
									? { duration: 2, repeat: Infinity, ease: "easeInOut" }
									: undefined
							}
						/>
					) : showSubtaskProgress ? (
						// Determinate progress for coding phase
						<motion.div
							key="determinate"
							className={cn("h-full rounded-full", colors.color)}
							initial={{ width: 0 }}
							animate={{ width: `${displayProgress}%` }}
							transition={{ duration: 0.5, ease: "easeOut" }}
						/>
					) : shouldAnimate && isIndeterminatePhase ? (
						// Indeterminate animated progress for planning/validation (only when visible)
						<motion.div
							key="indeterminate"
							className={cn("absolute h-full w-1/3 rounded-full", colors.color)}
							animate={{
								x: ["-100%", "400%"],
							}}
							transition={{
								duration: 1.5,
								repeat: Infinity,
								ease: "easeInOut",
							}}
						/>
					) : isRunning && isIndeterminatePhase && !isVisible ? (
						// Static placeholder when not visible but running
						<motion.div
							key="indeterminate-static"
							className={cn(
								"absolute h-full w-1/3 rounded-full left-1/3",
								colors.color,
							)}
						/>
					) : null}
				</AnimatePresence>
			</div>
		</div>
	);
});

/**
 * Mini phase steps indicator showing the overall flow
 */
const PhaseStepsIndicator = memo(function PhaseStepsIndicator({
	currentPhase,
	isStuck,
	isVisible = true,
	onPlanClick,
}: {
	currentPhase: ExecutionPhase;
	isStuck: boolean;
	isVisible?: boolean;
	onPlanClick?: () => void;
}) {
	const { t } = useTranslation("tasks");

	const phases: { key: ExecutionPhase; labelKey: string }[] = [
		{ key: "planning", labelKey: "execution.shortPhases.plan" },
		{ key: "coding", labelKey: "execution.shortPhases.code" },
		{ key: "qa_review", labelKey: "execution.shortPhases.qa" },
	];

	const getPhaseState = (phaseKey: ExecutionPhase) => {
		const phaseOrder = [
			"planning",
			"coding",
			"qa_review",
			"qa_fixing",
			"complete",
		];
		const currentIndex = phaseOrder.indexOf(currentPhase);
		const phaseIndex = phaseOrder.indexOf(phaseKey);

		if (currentPhase === "failed") return "failed";
		if (currentPhase === "complete") return "complete";
		if (
			phaseKey === currentPhase ||
			(phaseKey === "qa_review" && currentPhase === "qa_fixing")
		) {
			return isStuck ? "stuck" : "active";
		}
		if (phaseIndex < currentIndex) return "complete";
		return "pending";
	};

	const handlePlanClick = (e: MouseEvent) => {
		e.stopPropagation();
		onPlanClick?.();
	};

	return (
		<div className="flex items-center gap-0.5">
			{phases.map((phase, index) => {
				const state = getPhaseState(phase.key);
				const shouldAnimate = state === "active" && !isStuck && isVisible;
				const isPlanClickable =
					phase.key === "planning" && state === "complete" && !!onPlanClick;

				return (
					<div key={phase.key} className="flex items-center">
						<motion.div
							className={cn(
								"flex items-center gap-0.5 px-1 py-0.5 rounded text-3xs font-medium",
								state === "complete" && "bg-success/10 text-success",
								state === "active" && "bg-primary/10 text-primary",
								state === "stuck" && "bg-warning/10 text-warning",
								state === "failed" && "bg-destructive/10 text-destructive",
								state === "pending" && "bg-muted text-muted-foreground",
								isPlanClickable &&
									"cursor-pointer hover:bg-success/20 transition-colors",
							)}
							animate={
								shouldAnimate ? { opacity: [1, 0.6, 1] } : { opacity: 1 }
							}
							transition={
								shouldAnimate
									? { duration: 1.5, repeat: Infinity, ease: "easeInOut" }
									: undefined
							}
							onClick={isPlanClickable ? handlePlanClick : undefined}
							title={
								isPlanClickable
									? t("execution.shortPhases.planTooltip")
									: undefined
							}
							role={isPlanClickable ? "button" : undefined}
						>
							{state === "complete" && (
								// biome-ignore lint/a11y/noSvgWithoutTitle: SVG is decorative
								<svg
									className="h-2.5 w-2.5"
									fill="none"
									viewBox="0 0 24 24"
									stroke="currentColor"
								>
									<path
										strokeLinecap="round"
										strokeLinejoin="round"
										strokeWidth={3}
										d="M5 13l4 4L19 7"
									/>
								</svg>
							)}
							{t(phase.labelKey)}
						</motion.div>
						{index < phases.length - 1 && (
							<div
								className={cn(
									"w-1.5 h-px mx-0.5",
									getPhaseState(phases[index + 1].key) === "pending"
										? "bg-border"
										: "bg-success/50",
								)}
							/>
						)}
					</div>
				);
			})}
		</div>
	);
});
