import {
	AlertCircle,
	ChevronRight,
	ClipboardCheck,
	ExternalLink,
	FileArchive,
	FileJson,
	FileText,
	FolderOpen,
	Gauge,
	ListChecks,
	Loader2,
	Map as MapIcon,
	RefreshCw,
	Target,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import type { Task } from "../../../shared/types";
import { cn } from "../../lib/utils";
import { useSettingsStore } from "../../stores/settings-store";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import {
	resolveTaskFiles,
	type TaskFileEntry,
	type TaskFileStatus,
	type TaskFilesResult,
} from "./task-files-model";
import { WorkingDocView, type WorkingDocMode, hasReadableView } from "./WorkingDocView";
import {
	groupWorkingDocs,
	isTooLargeError,
	looksBinary,
	type WorkingDoc,
	type WorkingDocFile,
	type WorkingDocIcon,
} from "./working-docs-model";

interface TaskFilesProps {
	task: Task;
	/** The task's project, to read files the task changed once merged. */
	projectPath?: string;
}

// The spec folder is walked this deep, and at most this many files are listed:
// a provider may keep notes in subfolders, never a whole tree.
const MAX_SPEC_DEPTH = 3;
const MAX_SPEC_FILES = 400;

/** One entry of the list: a file the task changed, or a working document. */
type Selection =
	| { kind: "task"; entry: TaskFileEntry }
	| { kind: "spec"; doc: WorkingDoc };

/** Why a working document's text is not shown. */
type ContentNotice = "binary" | "tooLarge";

function selectionKey(selection: Selection): string {
	return selection.kind === "task"
		? `task:${selection.entry.path}`
		: `spec:${selection.doc.path}`;
}

function selectionName(selection: Selection): string {
	return selection.kind === "task"
		? selection.entry.path
		: selection.doc.relPath;
}

const DOC_ICONS: Record<WorkingDocIcon, typeof FileText> = {
	request: Target,
	spec: FileText,
	plan: ListChecks,
	context: MapIcon,
	complexity: Gauge,
	report: ClipboardCheck,
	markdown: FileText,
	json: FileJson,
	text: FileText,
	binary: FileArchive,
};

// Get icon for file type
function getFileIcon(filename: string) {
	if (filename.endsWith(".json")) {
		return <FileJson className="h-4 w-4 shrink-0 text-warning" />;
	}
	return <FileText className="h-4 w-4 shrink-0 text-blue-500" />;
}

const STATUS_STYLE: Record<TaskFileStatus, string> = {
	added: "text-success",
	modified: "text-warning",
	deleted: "text-destructive",
	renamed: "text-sky-500",
	unknown: "text-muted-foreground",
};

const STATUS_LETTER: Record<TaskFileStatus, string> = {
	added: "A",
	modified: "M",
	deleted: "D",
	renamed: "R",
	unknown: "•",
};

const EMPTY_TASK_FILES: TaskFilesResult = {
	files: [],
	root: null,
	source: "none",
	error: null,
};

export function TaskFiles({ task, projectPath }: TaskFilesProps) {
	const { t } = useTranslation(["tasks"]);
	const { settings } = useSettingsStore(
		useShallow((s) => ({ settings: s.settings })),
	);

	// Files the task created / modified / deleted
	const [taskFiles, setTaskFiles] = useState<TaskFilesResult>(EMPTY_TASK_FILES);
	// Files of the spec folder (request, spec, plan, notes of any provider)
	const [specFiles, setSpecFiles] = useState<WorkingDocFile[]>([]);
	const [isLoadingFiles, setIsLoadingFiles] = useState(true);
	const [specError, setSpecError] = useState(false);

	// State for file content
	const [selected, setSelected] = useState<Selection | null>(null);
	// The latest pick, set as soon as it is made: a read that answers after a
	// newer pick is dropped.
	const pickRef = useRef<Selection | null>(null);
	const [fileContent, setFileContent] = useState<string | null>(null);
	/** True when the content shown is the file's diff, not its text. */
	const [contentIsPatch, setContentIsPatch] = useState(false);
	const [isLoadingContent, setIsLoadingContent] = useState(false);
	const [contentError, setContentError] = useState<string | null>(null);
	const [contentNotice, setContentNotice] = useState<ContentNotice | null>(
		null,
	);
	/** Readable or raw, kept from one document to the next. */
	const [docMode, setDocMode] = useState<WorkingDocMode>("readable");

	// The subtasks' recorded files, by value: the task object is replaced on
	// every progress event, which must not reload the list each time.
	const subtaskFilesKey = JSON.stringify(
		(task.subtasks ?? []).map((s) => s.files ?? []),
	);
	const subtaskFiles = useMemo(
		() =>
			(JSON.parse(subtaskFilesKey) as string[][]).map((files) => ({ files })),
		[subtaskFilesKey],
	);

	const loadTaskFiles = useCallback(async (): Promise<TaskFilesResult> => {
		const api = window.electronAPI;
		let worktreePath: string | null = null;
		try {
			const status = await api.getWorktreeStatus(task.id);
			if (status.success && status.data?.exists) {
				worktreePath = status.data.worktreePath ?? null;
			}
		} catch {
			// No status: the diff below says whether the task has changes.
		}
		let diff: Parameters<typeof resolveTaskFiles>[0]["diff"];
		try {
			const result = await api.getWorktreeDiff(task.id);
			diff = {
				success: result.success,
				files: result.data?.files,
				error: result.error,
			};
		} catch (err) {
			diff = {
				success: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
		return resolveTaskFiles({
			diff,
			worktreePath,
			projectPath: projectPath ?? null,
			subtasks: subtaskFiles,
		});
	}, [task.id, subtaskFiles, projectPath]);

	const loadSpecFiles = useCallback(async (): Promise<WorkingDocFile[]> => {
		// A server card may have no spec folder on this machine.
		if (!task.specsPath) return [];
		const files: WorkingDocFile[] = [];
		const walk = async (dir: string, prefix: string, depth: number) => {
			const result = await window.electronAPI.listDirectory(dir);
			if (!result.success || !result.data) {
				// The root's failure is shown (not its reason); a subfolder that
				// cannot be listed is skipped.
				if (depth === 0) throw new Error(result.error);
				return;
			}
			const subfolders: { path: string; prefix: string }[] = [];
			for (const node of result.data) {
				// Hidden files are the pipeline's own state (session markers, env).
				if (node.name.startsWith(".")) continue;
				const relPath = `${prefix}${node.name}`;
				if (node.isDirectory) {
					if (depth + 1 < MAX_SPEC_DEPTH) {
						subfolders.push({ path: node.path, prefix: `${relPath}/` });
					}
				} else if (files.length < MAX_SPEC_FILES) {
					files.push({ path: node.path, relPath });
				}
			}
			for (const folder of subfolders) {
				await walk(folder.path, folder.prefix, depth + 1);
			}
		};
		await walk(task.specsPath, "", 0);
		return files;
	}, [task.specsPath]);

	const loadFiles = useCallback(async () => {
		setIsLoadingFiles(true);
		setSpecError(false);
		// loadTaskFiles catches its own failures and reports them in its result.
		const [taskResult, specResult] = await Promise.all([
			loadTaskFiles(),
			loadSpecFiles().then(
				(files) => ({ files, failed: false }),
				() => ({ files: [] as WorkingDocFile[], failed: true }),
			),
		]);
		setTaskFiles(taskResult);
		setSpecFiles(specResult.files);
		setSpecError(specResult.failed);
		setIsLoadingFiles(false);
	}, [loadTaskFiles, loadSpecFiles]);

	// The working documents, by group (request, approach, other)
	const docGroups = useMemo(() => groupWorkingDocs(specFiles), [specFiles]);

	// Every entry of the list, in display order (task files, then documents)
	const entries = useMemo<Selection[]>(
		() => [
			...taskFiles.files.map(
				(entry): Selection => ({ kind: "task", entry }),
			),
			...docGroups.flatMap(({ docs }) =>
				docs.map((doc): Selection => ({ kind: "spec", doc })),
			),
		],
		[taskFiles.files, docGroups],
	);

	// Load the selected file's content
	const loadContent = useCallback(
		async (selection: Selection) => {
			pickRef.current = selection;
			const current = () => pickRef.current === selection;
			setSelected(selection);
			setIsLoadingContent(true);
			setContentError(null);
			setFileContent(null);
			setContentIsPatch(false);
			setContentNotice(null);

			try {
				if (selection.kind === "spec") {
					if (selection.doc.binary) {
						setContentNotice("binary");
						return;
					}
					const result = await window.electronAPI.readFile(
						selection.doc.path,
					);
					if (!current()) return;
					if (!result.success || result.data === undefined) {
						if (result.error && isTooLargeError(result.error)) {
							setContentNotice("tooLarge");
							return;
						}
						throw new Error(result.error || t("tasks:files.readFailed"));
					}
					if (looksBinary(result.data)) {
						setContentNotice("binary");
						return;
					}
					setFileContent(result.data);
					return;
				}

				const { entry } = selection;
				let readError: string | undefined;
				if (entry.status !== "deleted" && taskFiles.root) {
					const result = await window.electronAPI.worktreeReadFile(
						taskFiles.root,
						entry.path,
					);
					if (!current()) return;
					if (result.success && result.data !== undefined) {
						setFileContent(result.data);
						return;
					}
					readError = result.error;
				}
				// A deleted file, a binary, a server-mode task: the diff is what
				// can be shown.
				if (entry.patch) {
					setFileContent(entry.patch);
					setContentIsPatch(true);
					return;
				}
				throw new Error(readError || t("tasks:files.readFailed"));
			} catch (err) {
				if (!current()) return;
				setContentError(err instanceof Error ? err.message : String(err));
			} finally {
				if (current()) setIsLoadingContent(false);
			}
		},
		[taskFiles.root, t],
	);

	// Load files on mount and when the task's paths change
	useEffect(() => {
		void loadFiles();
	}, [loadFiles]);

	// Auto-select the first file (a file the task created, else spec.md)
	useEffect(() => {
		if (entries.length > 0 && selected === null) {
			void loadContent(entries[0]);
		}
	}, [entries, loadContent, selected]);

	const selectedKey = selected ? selectionKey(selected) : null;

	// The shown diff's lines, keyed by position (a patch is static text).
	const patchLines = useMemo(() => {
		if (!contentIsPatch || fileContent === null) return [];
		const lines: { key: string; line: string }[] = [];
		for (const line of fileContent.split("\n")) {
			lines.push({ key: `l${lines.length}`, line });
		}
		return lines;
	}, [contentIsPatch, fileContent]);

	// Open the selected file's folder in the IDE
	// The button only shows with an IDE set and a file picked.
	const handleOpenInIDE = useCallback(async () => {
		const pick = selected as Selection;
		// A spec file is listed only when the task has a spec folder.
		const target = pick.kind === "task" ? taskFiles.root : task.specsPath;
		if (!target) return;
		try {
			await window.electronAPI.worktreeOpenInIDE(
				target,
				settings.preferredIDE as NonNullable<typeof settings.preferredIDE>,
			);
		} catch (err) {
			console.error("Failed to open in IDE:", err);
		}
	}, [settings.preferredIDE, selected, taskFiles.root, task.specsPath]);

	// Keyboard navigation for the file list
	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (entries.length === 0) return;
			// -1 when nothing is selected yet.
			const currentIndex = entries.findIndex(
				(entry) => selectionKey(entry) === selectedKey,
			);
			let next: number | null = null;
			switch (e.key) {
				case "ArrowDown":
					if (currentIndex < entries.length - 1) next = currentIndex + 1;
					break;
				case "ArrowUp":
					if (currentIndex > 0) next = currentIndex - 1;
					break;
				case "Home":
					next = 0;
					break;
				case "End":
					next = entries.length - 1;
					break;
				default:
					return;
			}
			e.preventDefault();
			if (next !== null) void loadContent(entries[next]);
		},
		[entries, selectedKey, loadContent],
	);

	const docName = (doc: WorkingDoc) =>
		doc.knownId ? t(`tasks:files.docs.${doc.knownId}.name`) : doc.relPath;

	const renderDoc = (doc: WorkingDoc) => {
		const selection: Selection = { kind: "spec", doc };
		const key = selectionKey(selection);
		const isSelected = key === selectedKey;
		const Icon = DOC_ICONS[doc.icon];
		return (
			<button
				type="button"
				key={key}
				role="option"
				aria-selected={isSelected}
				title={doc.relPath}
				onClick={() => void loadContent(selection)}
				className={cn(
					"w-full flex items-start gap-2 px-2 py-1.5 rounded-md text-left transition-colors",
					"hover:bg-secondary/50 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1",
					isSelected && "bg-primary/10 ring-1 ring-inset ring-primary/40",
				)}
			>
				<span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-muted">
					<Icon className="h-3.5 w-3.5 text-muted-foreground" />
				</span>
				<span className="min-w-0 flex-1">
					<span className="block truncate text-xs font-medium text-foreground">
						{docName(doc)}
					</span>
					{doc.knownId && (
						<span className="block text-3xs text-muted-foreground">
							{t(`tasks:files.docs.${doc.knownId}.description`)}
						</span>
					)}
					{doc.knownId && (
						<code className="block truncate text-3xs text-muted-foreground">
							{doc.relPath}
						</code>
					)}
				</span>
			</button>
		);
	};

	// A file the task created or changed (this section moves to the
	// « Changements » tab next).
	const renderEntry = (entry: TaskFileEntry) => {
		const selection: Selection = { kind: "task", entry };
		const key = selectionKey(selection);
		const isSelected = key === selectedKey;
		const name = entry.path.split("/").pop() as string;
		const folder = entry.path.includes("/")
			? entry.path.slice(0, entry.path.lastIndexOf("/"))
			: null;
		return (
			<button
				type="button"
				key={key}
				role="option"
				aria-selected={isSelected}
				title={entry.path}
				onClick={() => void loadContent(selection)}
				className={cn(
					"w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left transition-colors",
					"hover:bg-secondary/50 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1",
					isSelected && "bg-secondary",
				)}
			>
				<span
					className={cn(
						"w-4 shrink-0 text-center font-mono text-3xs font-semibold",
						STATUS_STYLE[entry.status],
					)}
					title={t(`tasks:files.status.${entry.status}`)}
				>
					{STATUS_LETTER[entry.status]}
				</span>
				<span className="min-w-0 flex-1">
					<span
						className={cn(
							"block truncate text-xs font-medium",
							entry.status === "deleted" && "line-through text-muted-foreground",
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
				{isSelected && (
					<ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
				)}
			</button>
		);
	};

	// Render file content based on type
	const renderContent = () => {
		if (!selected) {
			return (
				<div className="h-full flex items-center justify-center text-muted-foreground">
					<div className="text-center">
						<FileText className="h-8 w-8 mx-auto mb-2 opacity-50" />
						<p className="text-sm">{t("tasks:files.selectFile")}</p>
					</div>
				</div>
			);
		}

		if (isLoadingContent) {
			return (
				<div className="h-full flex items-center justify-center">
					<Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
				</div>
			);
		}

		if (contentError) {
			return (
				<div className="h-full flex items-center justify-center">
					<div className="text-center px-4">
						<AlertCircle className="h-8 w-8 mx-auto mb-2 text-destructive" />
						<p className="text-sm text-destructive mb-1">
							{t("tasks:files.errorLoadingContent")}
						</p>
						<p className="text-xs text-muted-foreground mb-2 break-all">
							{contentError}
						</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() => void loadContent(selected)}
						>
							<RefreshCw className="h-3 w-3 mr-1" />
							{t("tasks:files.retry")}
						</Button>
					</div>
				</div>
			);
		}

		if (contentNotice) {
			return (
				<div className="h-full flex items-center justify-center">
					<div className="text-center px-4 max-w-sm">
						<FileArchive className="h-8 w-8 mx-auto mb-2 text-muted-foreground/50" />
						<p className="text-sm text-muted-foreground">
							{t(`tasks:files.notice.${contentNotice}`)}
						</p>
					</div>
				</div>
			);
		}

		// Not loading, no error, no notice: every read path has set the content.
		const content = fileContent as string;

		if (contentIsPatch) {
			return (
				<pre className="text-xs font-mono whitespace-pre-wrap break-words p-4">
					{patchLines.map(({ key, line }) => (
						<span
							key={key}
							className={cn(
								"block",
								line.startsWith("+") && !line.startsWith("+++")
									? "text-success"
									: line.startsWith("-") && !line.startsWith("---")
										? "text-destructive"
										: "text-muted-foreground",
							)}
						>
							{line || " "}
						</span>
					))}
				</pre>
			);
		}

		if (selected.kind === "spec" && content !== "") {
			return (
				<WorkingDocView doc={selected.doc} content={content} mode={docMode} />
			);
		}

		// Render JSON with formatting
		if (selectionName(selected).endsWith(".json")) {
			try {
				const formatted = JSON.stringify(JSON.parse(content), null, 2);
				return (
					<pre className="text-xs font-mono text-foreground whitespace-pre-wrap break-words p-4">
						{formatted}
					</pre>
				);
			} catch {
				// If JSON parsing fails, show raw content
			}
		}

		if (content === "") {
			return (
				<p className="p-4 text-xs italic text-muted-foreground">
					{t("tasks:files.emptyFile")}
				</p>
			);
		}

		// Render text files
		return (
			<pre className="text-xs font-mono text-foreground whitespace-pre-wrap break-words p-4">
				{content}
			</pre>
		);
	};

	const sectionTitle = (label: string, count: number) => (
		<div className="flex items-center justify-between px-2 pt-2 pb-1">
			<span className="text-3xs font-semibold uppercase tracking-wide text-muted-foreground">
				{label}
			</span>
			<span className="text-3xs text-muted-foreground">{count}</span>
		</div>
	);

	const nothingAtAll =
		!isLoadingFiles &&
		taskFiles.files.length === 0 &&
		specFiles.length === 0 &&
		taskFiles.error === null &&
		!specError;

	if (nothingAtAll && !task.specsPath) {
		return (
			<div className="h-full flex items-center justify-center">
				<div className="text-center py-12">
					<FolderOpen className="h-10 w-10 mx-auto mb-3 text-muted-foreground/30" />
					<p className="text-sm font-medium text-muted-foreground mb-1">
						{t("tasks:files.noFiles")}
					</p>
				</div>
			</div>
		);
	}

	const selectedName = selected ? selectionName(selected) : null;
	// The Readable / Raw switch, for a document shown that has a readable form.
	const showModeSwitch =
		selected?.kind === "spec" &&
		!isLoadingContent &&
		!contentError &&
		!contentNotice &&
		!!fileContent &&
		hasReadableView(selected.doc, fileContent);

	return (
		<div className="h-full flex">
			{/* File list sidebar */}
			<div className="w-72 shrink-0 border-r border-border flex flex-col">
				{/* Sidebar header */}
				<div className="px-3 py-2 border-b border-border flex items-center justify-between">
					<span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
						{t("tasks:files.title")}
					</span>
					<Button
						variant="ghost"
						size="icon"
						className="h-6 w-6"
						onClick={() => void loadFiles()}
						disabled={isLoadingFiles}
						aria-label={t("tasks:files.refresh")}
					>
						<RefreshCw
							className={cn("h-3 w-3", isLoadingFiles && "animate-spin")}
						/>
					</Button>
				</div>
				<ScrollArea className="flex-1">
					{isLoadingFiles && entries.length === 0 ? (
						<div className="flex items-center justify-center py-8">
							<Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
						</div>
					) : (
						<div
							className="p-2 space-y-1"
							role="listbox"
							aria-label={t("tasks:files.title")}
							tabIndex={entries.length > 0 ? 0 : -1}
							onKeyDown={handleKeyDown}
						>
							{/* Files the task created or changed */}
							{sectionTitle(
								t("tasks:files.taskChanges"),
								taskFiles.files.length,
							)}
							{taskFiles.source === "subtasks" && (
								<p className="px-2 pb-1 text-3xs text-muted-foreground">
									{t("tasks:files.fromSubtasks")}
								</p>
							)}
							{taskFiles.error !== null ? (
								<div className="px-2 py-2">
									<p className="flex items-start gap-1 text-2xs text-destructive">
										<AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
										<span>
											{t("tasks:files.errorLoadingChanges")}
											{taskFiles.error && (
												<span className="block break-all text-muted-foreground">
													{taskFiles.error}
												</span>
											)}
										</span>
									</p>
								</div>
							) : taskFiles.files.length === 0 ? (
								<p className="px-2 py-2 text-2xs text-muted-foreground">
									{t("tasks:files.noTaskChanges")}
								</p>
							) : (
								taskFiles.files.map(renderEntry)
							)}

							{/* Working documents: the spec folder, by group */}
							{task.specsPath && (
								specError ? (
										<div className="px-2 py-2">
											<p className="text-2xs text-destructive mb-2">
												{t("tasks:files.errorLoading")}
											</p>
											<Button
												variant="outline"
												size="sm"
												onClick={() => void loadFiles()}
												className="text-xs"
											>
												<RefreshCw className="h-3 w-3 mr-1" />
												{t("tasks:files.retry")}
											</Button>
										</div>
									) : docGroups.length === 0 ? (
										<>
											{sectionTitle(t("tasks:files.title"), 0)}
											<p className="px-2 py-2 text-2xs text-muted-foreground">
												{t("tasks:files.noDocs")}
											</p>
										</>
									) : (
										docGroups.map(({ group, docs }) => (
											<div key={group} className="space-y-1">
												{sectionTitle(
													t(`tasks:files.docGroups.${group}`),
													docs.length,
												)}
												{docs.map(renderDoc)}
											</div>
										))
									)
							)}
						</div>
					)}
				</ScrollArea>
			</div>

			{/* File content area */}
			<div className="flex-1 min-w-0 flex flex-col">
				{/* Content header */}
				{selectedName && selected && (
					<div className="px-4 py-2 border-b border-border flex items-center gap-2 shrink-0 bg-muted/30">
						{getFileIcon(selectedName)}
						{selected.kind === "spec" ? (
							<span className="flex min-w-0 flex-1 items-baseline gap-2">
								<span className="truncate text-sm font-medium">
									{docName(selected.doc)}
								</span>
								{selected.doc.knownId && (
									<code className="truncate text-3xs text-muted-foreground">
										{selected.doc.relPath}
									</code>
								)}
							</span>
						) : (
							<span className="text-sm font-medium flex-1 truncate">
								{selectedName}
							</span>
						)}
						{showModeSwitch && (
							<fieldset
								aria-label={t("tasks:files.mode.label")}
								className="inline-flex shrink-0 gap-0.5 rounded-md border border-border bg-background p-0.5"
							>
								{(["readable", "raw"] as const).map((mode) => (
									<button
										key={mode}
										type="button"
										aria-pressed={docMode === mode}
										onClick={() => setDocMode(mode)}
										className={cn(
											"rounded px-2 py-0.5 text-2xs transition-colors",
											docMode === mode
												? "bg-card font-semibold text-foreground shadow-sm ring-1 ring-border"
												: "text-muted-foreground hover:text-foreground",
										)}
									>
										{t(`tasks:files.mode.${mode}`)}
									</button>
								))}
							</fieldset>
						)}
						{selected.kind === "task" && (
							<span
								className={cn(
									"text-xs",
									STATUS_STYLE[selected.entry.status],
								)}
							>
								{t(`tasks:files.status.${selected.entry.status}`)}
							</span>
						)}
						{settings.preferredIDE && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon"
										className="h-7 w-7"
										onClick={handleOpenInIDE}
										aria-label={t("tasks:files.openInIDE")}
									>
										<ExternalLink className="h-4 w-4" />
									</Button>
								</TooltipTrigger>
								<TooltipContent>{t("tasks:files.openInIDE")}</TooltipContent>
							</Tooltip>
						)}
					</div>
				)}
				<ScrollArea className="flex-1">{renderContent()}</ScrollArea>
			</div>
		</div>
	);
}
