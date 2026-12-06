/**
 * The middle of the « Changements » tab: the opened file's diff against the
 * base, read on demand (TASK_FILE_DIFF) and read again, without a blank
 * between, each time the live list says the file changed. A file only the
 * subtasks recorded (merged task, no diff left) is shown as it is now.
 */
import { AlertCircle, Eye, ExternalLink, FileArchive, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { DiffModeToggle } from "../../ui/diff-mode-toggle";
import {
	type DiffViewMode,
	readStoredDiffViewMode,
	storeDiffViewMode,
} from "../../ui/diff-model";
import { DiffViewer } from "../../ui/diff-viewer";
import { ScrollArea } from "../../ui/scroll-area";
import type { ChangeViewEntry } from "./changes-view-model";
import { LineCounts } from "./ChangesTree";

type Loaded =
	| { kind: "loading" }
	| { kind: "patch"; patch: string }
	| { kind: "text"; text: string }
	| { kind: "binary" }
	| { kind: "error"; message: string };

interface ChangeDiffPaneProps {
	taskId: string;
	entry: ChangeViewEntry;
	/** Folder a recorded file is read from (worktree, else the project). */
	readRoot: string | null;
	/** Changes when the file's entry changes: the diff is read again. */
	version: string;
	/** « Suivre l'agent »: shown while the agent runs. */
	follow?: { on: boolean; toggle: () => void };
	/** Open the task's folder in the IDE; absent without an IDE set. */
	onOpenInIDE?: () => void;
}

export function ChangeDiffPane({
	taskId,
	entry,
	readRoot,
	version,
	follow,
	onOpenInIDE,
}: ChangeDiffPaneProps) {
	const { t } = useTranslation(["tasks"]);
	const [mode, setMode] = useState<DiffViewMode>(readStoredDiffViewMode);
	const [loaded, setLoaded] = useState<Loaded>({ kind: "loading" });
	// The file and version on screen (or being read).
	const shown = useRef<{ path: string; version: string } | null>(null);

	useEffect(() => {
		let cancelled = false;
		// Another file starts blank; the same file keeps its diff while it is read again.
		if (shown.current?.path !== entry.path) setLoaded({ kind: "loading" });
		shown.current = { path: entry.path, version };
		const read = async (): Promise<Loaded> => {
			if (entry.binary) return { kind: "binary" };
			if (entry.status === "unknown") {
				if (!readRoot) return { kind: "error", message: t("tasks:changes.diff.nowhereToRead") };
				const result = await globalThis.electronAPI.worktreeReadFile(readRoot, entry.path);
				return result.success && result.data !== undefined
					? { kind: "text", text: result.data }
					: { kind: "error", message: result.error ?? "" };
			}
			const result = await globalThis.electronAPI.getFileDiff(taskId, entry.path);
			return result.success && result.data
				? { kind: "patch", patch: result.data.patch ?? "" }
				: { kind: "error", message: result.error ?? "" };
		};
		read()
			.catch((failure: unknown): Loaded => ({
				kind: "error",
				message: failure instanceof Error ? failure.message : String(failure),
			}))
			.then((next) => {
				if (!cancelled) setLoaded(next);
			});
		return () => {
			cancelled = true;
		};
	}, [taskId, entry.path, entry.binary, entry.status, readRoot, version, t]);

	const changeMode = (next: DiffViewMode) => {
		setMode(next);
		storeDiffViewMode(next);
	};

	return (
		<div className="flex h-full min-w-0 flex-col">
			<div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/30 px-3 py-2">
				<code className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={entry.path}>
					{entry.path}
				</code>
				<LineCounts file={entry} />
				{follow && (
					<Button
						variant="outline"
						size="sm"
						aria-pressed={follow.on}
						onClick={follow.toggle}
						className={cn(
							"h-7 gap-1.5 text-xs",
							follow.on && "border-success/40 bg-success/10 text-success hover:bg-success/15",
						)}
					>
						<Eye className="h-3.5 w-3.5" aria-hidden />
						{t("tasks:changes.follow")}
					</Button>
				)}
				{loaded.kind === "patch" && <DiffModeToggle value={mode} onChange={changeMode} />}
				{onOpenInIDE && (
					<Button
						variant="outline"
						size="icon"
						className="h-7 w-7"
						onClick={onOpenInIDE}
						aria-label={t("tasks:changes.ide")}
						title={t("tasks:changes.ide")}
					>
						<ExternalLink className="h-3.5 w-3.5" aria-hidden />
					</Button>
				)}
			</div>
			<ScrollArea className="flex-1">
				<PaneBody loaded={loaded} mode={mode} path={entry.path} />
			</ScrollArea>
		</div>
	);
}

function PaneBody({ loaded, mode, path }: { loaded: Loaded; mode: DiffViewMode; path: string }) {
	const { t } = useTranslation(["tasks"]);
	switch (loaded.kind) {
		case "loading":
			return (
				<div className="flex h-40 items-center justify-center">
					<Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label={t("tasks:changes.diff.loading")} />
				</div>
			);
		case "binary":
			return (
				<Centered icon={<FileArchive className="h-7 w-7 text-muted-foreground/60" aria-hidden />}>
					{t("tasks:changes.diff.binary")}
				</Centered>
			);
		case "error":
			return (
				<Centered icon={<AlertCircle className="h-7 w-7 text-destructive" aria-hidden />}>
					<span className="block text-destructive">{t("tasks:changes.diff.error")}</span>
					{loaded.message && (
						<span className="mt-1 block break-all text-2xs text-muted-foreground">{loaded.message}</span>
					)}
				</Centered>
			);
		case "text":
			return (
				<div>
					<p className="border-b border-border px-4 py-2 text-2xs text-muted-foreground">
						{t("tasks:changes.diff.recordedNote")}
					</p>
					<pre className="whitespace-pre-wrap break-words p-4 font-mono text-xs text-foreground">
						{loaded.text}
					</pre>
				</div>
			);
		default:
			return loaded.patch.trim() === "" ? (
				<Centered>{t("tasks:changes.diff.noLines")}</Centered>
			) : (
				<DiffViewer patch={loaded.patch} viewMode={mode} filePath={path} />
			);
	}
}

function Centered({ icon, children }: { icon?: React.ReactNode; children: React.ReactNode }) {
	return (
		<div className="flex h-40 flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted-foreground">
			{icon}
			<div>{children}</div>
		</div>
	);
}
