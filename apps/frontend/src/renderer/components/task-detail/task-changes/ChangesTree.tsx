/**
 * The left column of the « Changements » tab: the future PR's files, by
 * folder or under the subtask that wrote them. A row says how the file
 * changed (A/M/D/R), its line counts, whether it is still being written, and
 * marks the file the agent is writing right now.
 */
import { Check, CircleDot, Folder, Pencil } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Subtask } from "../../../../shared/types";
import type { TaskChangeEntry } from "../../../../shared/types/task-changes";
import { cn } from "../../../lib/utils";
import {
	type ChangeViewEntry,
	groupByFolder,
	groupBySubtask,
	splitPath,
} from "./changes-view-model";

export type ChangesGrouping = "folders" | "subtasks";

const STATUS_LETTER: Record<ChangeViewEntry["status"], string> = {
	added: "A",
	modified: "M",
	deleted: "D",
	renamed: "R",
	unknown: "•",
};

const STATUS_BADGE: Record<ChangeViewEntry["status"], string> = {
	added: "bg-success/15 text-success",
	modified: "bg-warning/15 text-warning",
	deleted: "bg-destructive/15 text-destructive",
	renamed: "bg-info/15 text-info",
	unknown: "bg-muted text-muted-foreground",
};

interface ChangesTreeProps {
	entries: ChangeViewEntry[];
	grouping: ChangesGrouping;
	subtasks: Pick<Subtask, "id" | "title" | "status" | "files">[];
	selectedPath: string | null;
	/** The file the agent is writing, marked while it runs. */
	writingPath: string | null;
	onSelect: (path: string) => void;
}

interface Section {
	key: string;
	title: string;
	/** Right side of the heading: the subtask's state. */
	state?: Subtask["status"] | null;
	empty?: string;
	files: ChangeViewEntry[];
}

export function ChangesTree({
	entries,
	grouping,
	subtasks,
	selectedPath,
	writingPath,
	onSelect,
}: ChangesTreeProps) {
	const { t } = useTranslation(["tasks"]);

	const sections = useMemo<Section[]>(() => {
		if (grouping === "folders") {
			return groupByFolder(entries).map((group) => ({
				key: `folder:${group.folder}`,
				title: group.folder || t("tasks:changes.tree.root"),
				files: group.files,
			}));
		}
		return groupBySubtask(entries, subtasks).map((section) => ({
			key: `subtask:${section.subtaskId ?? "none"}`,
			title:
				section.number === null
					? t("tasks:changes.tree.unclaimed")
					: t("tasks:changes.tree.subtask", {
							number: section.number,
							title: section.title,
						}),
			state: section.status,
			empty:
				section.status === "completed"
					? t("tasks:changes.tree.noFileDone")
					: t("tasks:changes.tree.noFileYet"),
			files: section.files,
		}));
	}, [entries, grouping, subtasks, t]);

	// The order the arrows walk; a file listed under two subtasks appears twice.
	const order = useMemo(
		() => sections.flatMap((section) => section.files.map((file) => file.path)),
		[sections],
	);

	const handleKeyDown = (event: React.KeyboardEvent) => {
		// -1 before anything is picked.
		const current = order.indexOf(selectedPath as string);
		let next: number;
		switch (event.key) {
			case "ArrowDown":
				next = Math.min(order.length - 1, current + 1);
				break;
			case "ArrowUp":
				next = Math.max(0, current - 1);
				break;
			case "Home":
				next = 0;
				break;
			case "End":
				next = order.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		onSelect(order[next]);
	};

	return (
		<div
			role="listbox"
			aria-label={t("tasks:changes.tree.label")}
			tabIndex={0}
			onKeyDown={handleKeyDown}
			className="space-y-3 p-2 focus:outline-none"
		>
			{sections.map((section) => (
				<div key={section.key} className="space-y-0.5">
					<div className="flex items-start justify-between gap-2 px-2 pb-1">
						<span className="flex min-w-0 items-start gap-1.5 text-2xs font-semibold text-muted-foreground">
							{grouping === "folders" && (
								<Folder className="mt-px h-3 w-3 shrink-0" aria-hidden />
							)}
							<span className="break-words">{section.title}</span>
						</span>
						{section.state && <SubtaskState state={section.state} />}
					</div>
					{section.files.length === 0 ? (
						<p className="px-2 pb-1 text-2xs italic text-muted-foreground">
							{section.empty}
						</p>
					) : (
						section.files.map((file) => (
							<ChangeRow
								key={`${section.key}:${file.path}`}
								file={file}
								selected={file.path === selectedPath}
								writing={file.path === writingPath}
								onSelect={onSelect}
							/>
						))
					)}
				</div>
			))}
		</div>
	);
}

function SubtaskState({ state }: { state: Subtask["status"] }) {
	const { t } = useTranslation(["tasks"]);
	if (state === "completed") {
		return (
			<Check
				className="h-3.5 w-3.5 shrink-0 text-success"
				aria-label={t("tasks:changes.tree.state.completed")}
			/>
		);
	}
	return (
		<span
			className={cn(
				"shrink-0 text-3xs font-medium",
				state === "in_progress" ? "text-info" : "text-muted-foreground",
				(state === "failed" || state === "blocked") && "text-destructive",
			)}
		>
			{t(`tasks:changes.tree.state.${state}`)}
		</span>
	);
}

function ChangeRow({
	file,
	selected,
	writing,
	onSelect,
}: {
	file: ChangeViewEntry;
	selected: boolean;
	writing: boolean;
	onSelect: (path: string) => void;
}) {
	const { t } = useTranslation(["tasks"]);
	const { name, folder } = splitPath(file.path);
	return (
		<button
			type="button"
			role="option"
			aria-selected={selected}
			title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
			onClick={() => onSelect(file.path)}
			className={cn(
				"flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors",
				"hover:bg-secondary/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
				selected && "bg-primary/10 ring-1 ring-inset ring-primary/40",
			)}
		>
			<span
				className={cn(
					"grid h-4 w-4 shrink-0 place-items-center rounded font-mono text-3xs font-bold",
					writing ? "bg-info/15 text-info" : STATUS_BADGE[file.status],
				)}
				title={t(`tasks:changes.status.${file.status}`)}
			>
				{writing ? (
					<Pencil className="h-2.5 w-2.5" aria-hidden />
				) : (
					STATUS_LETTER[file.status]
				)}
			</span>
			<span className="min-w-0 flex-1">
				<span
					className={cn(
						"block truncate text-xs font-medium text-foreground",
						file.status === "deleted" && "text-muted-foreground line-through",
					)}
				>
					{name}
				</span>
				{folder && (
					<span className="block truncate text-3xs text-muted-foreground">
						{folder}
					</span>
				)}
			</span>
			{file.uncommitted && !writing && (
				<CircleDot
					className="h-3 w-3 shrink-0 text-info"
					aria-label={t("tasks:changes.tree.uncommitted")}
				/>
			)}
			<LineCounts file={file} />
		</button>
	);
}

export function LineCounts({ file }: { file: ChangeViewEntry }) {
	const { t } = useTranslation(["tasks"]);
	if (file.binary) {
		return (
			<span className="shrink-0 text-3xs text-muted-foreground">
				{t("tasks:changes.binary")}
			</span>
		);
	}
	// A recorded file (merged task) has no counts left.
	if (file.status === "unknown") return null;
	const { additions, deletions } = file as TaskChangeEntry;
	return (
		<span className="shrink-0 font-mono text-3xs tabular-nums">
			{additions > 0 && <span className="text-success">{`+${additions}`}</span>}
			{deletions > 0 && (
				<span className="ml-1 text-destructive">{`−${deletions}`}</span>
			)}
		</span>
	);
}
