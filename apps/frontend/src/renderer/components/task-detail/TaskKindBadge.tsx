import { Tag } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
	TASK_KINDS,
	type Task,
	type TaskKind,
} from "../../../shared/types/task";
import { useToast } from "../../hooks/use-toast";
import { cn } from "../../lib/utils";
import { persistUpdateTask } from "../../stores/task-store";
import { Badge } from "../ui/badge";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";

/** Below this the backend's verdict is a proposal, and the badge says so. */
const PROPOSED_BELOW = 0.6;

const KIND_COLORS: Record<TaskKind, string> = {
	feature: "border-sky-500/40 text-sky-700 dark:text-sky-300",
	bug_fix: "border-rose-500/40 text-rose-700 dark:text-rose-300",
	hotfix: "border-destructive/60 text-destructive font-semibold",
	investigation: "border-violet-500/40 text-violet-700 dark:text-violet-300",
	run: "border-warning/40 text-warning ",
	refactoring: "border-teal-500/40 text-teal-700 dark:text-teal-300",
	test: "border-success/40 text-success ",
	docs: "border-slate-500/40 text-slate-700 dark:text-slate-300",
	spike: "border-fuchsia-500/40 text-fuchsia-700 dark:text-fuchsia-300",
	upgrade: "border-indigo-500/40 text-indigo-700 dark:text-indigo-300",
};

interface TaskKindBadgeProps {
	task: Task;
	/** When true, the badge is a select that persists the user's choice. */
	editable?: boolean;
	className?: string;
}

/**
 * The kind of work a card asks for (`task.metadata.kind`), written by the
 * spec pipeline without a model and overridable here. A choice made here is
 * recorded with `kindSource: "user"`, which the backend never overwrites.
 */
export function TaskKindBadge({
	task,
	editable = false,
	className,
}: TaskKindBadgeProps) {
	const { t } = useTranslation(["tasks"]);
	const { toast } = useToast();
	const [saving, setSaving] = useState(false);

	const kind = task.metadata?.kind;
	if (!kind) return null;

	const source = task.metadata?.kindSource;
	const confidence = task.metadata?.kindConfidence;
	const proposed =
		source !== "user" &&
		typeof confidence === "number" &&
		confidence < PROPOSED_BELOW;
	const label = t(`kind.values.${kind}`);
	const sourceLabel = source ? t(`kind.source.${source}`) : "";
	const title = [t("kind.label"), label, sourceLabel, t("kind.help")]
		.filter(Boolean)
		.join(" · ");

	// The Select does not report the value it already holds, so `next` is a new kind.
	const onChange = async (next: TaskKind) => {
		setSaving(true);
		const ok = await persistUpdateTask(task.id, {
			metadata: { kind: next, kindSource: "user", kindConfidence: 1 },
		});
		setSaving(false);
		if (!ok) {
			toast({ title: t("kind.change"), variant: "destructive" });
		}
	};

	if (!editable) {
		return (
			<Badge
				variant="outline"
				className={cn("text-xs", KIND_COLORS[kind], className)}
				title={title}
			>
				<Tag className="h-3 w-3 mr-1" aria-hidden="true" />
				{label}
				{proposed && (
					<span className="ml-1 opacity-70">({t("kind.proposed")})</span>
				)}
			</Badge>
		);
	}

	// The app's Select (Radix), not a native <select>: a native list is drawn
	// by the OS and ignores the colour theme (white list in every dark theme).
	return (
		<Select
			value={kind}
			disabled={saving}
			onValueChange={(next) => void onChange(next as TaskKind)}
		>
			<SelectTrigger
				aria-label={t("kind.change")}
				title={title}
				className={cn(
					"h-auto w-auto gap-1 rounded-full bg-transparent px-2 py-0.5 text-xs",
					"cursor-pointer hover:bg-accent/40 [&>svg:last-child]:h-3 [&>svg:last-child]:w-3",
					KIND_COLORS[kind],
					className,
				)}
			>
				<Tag className="h-3 w-3 shrink-0" aria-hidden="true" />
				<SelectValue />
				{source === "user" ? (
					<span className="opacity-70">({t("kind.chosen")})</span>
				) : proposed ? (
					<span className="opacity-70">({t("kind.proposed")})</span>
				) : null}
			</SelectTrigger>
			<SelectContent>
				{TASK_KINDS.map((k) => (
					<SelectItem key={k} value={k} className="py-1.5 text-xs">
						{t(`kind.values.${k}`)}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
