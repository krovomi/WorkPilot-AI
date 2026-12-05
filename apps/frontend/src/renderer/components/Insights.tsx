import {
	AlertCircle,
	Bot,
	CheckCircle2,
	FileText,
	FolderSearch,
	Loader2,
	MessageSquare,
	PanelLeft,
	PanelLeftClose,
	Plus,
	Search,
	Send,
	Sparkles,
	User,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
	TASK_CATEGORY_COLORS,
	TASK_COMPLEXITY_COLORS,
} from "../../shared/constants";
import type {
	InsightsChatMessage,
	InsightsModelConfig,
} from "../../shared/types";
import { useServerViewLive } from "../hooks/useServerViewLive";
import { cn } from "../lib/utils";
import {
	createTaskFromSuggestion,
	deleteSession,
	loadInsightsSession,
	newSession,
	renameSession,
	sendMessage,
	switchSession,
	updateModelConfig,
	useInsightsStore,
} from "../stores/insights-store";
import { loadTasks, useTaskStore } from "../stores/task-store";
import {
	CharterButton,
	Chip,
	Chips,
	Composer,
	EmptyStage,
	ModuleHeader,
	ModuleStage,
	Notice,
	ScanLine,
} from "./charter";
import { ChatHistorySidebar } from "./ChatHistorySidebar";
import { InsightsModelSelector } from "./InsightsModelSelector";
import { LearningExplanationCard } from "./LearningExplanationCard";
import { LearningModeToggle } from "./LearningModeToggle";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { ScrollArea } from "./ui/scroll-area";
import { Textarea } from "./ui/textarea";

// createSafeLink - factory function that creates a SafeLink component with i18n support
const createSafeLink = (opensInNewWindowText: string) => {
	return function SafeLink({
		href,
		children,
		...props
	}: React.AnchorHTMLAttributes<HTMLAnchorElement>) {
		// Validate URL - only allow http, https, and relative links
		const isValidUrl =
			href &&
			(href.startsWith("http://") ||
				href.startsWith("https://") ||
				href.startsWith("/") ||
				href.startsWith("#"));

		if (!isValidUrl) {
			// For invalid or potentially malicious URLs, render as plain text
			return <span className="text-muted-foreground">{children}</span>;
		}

		// External links get security attributes and accessibility indicator
		const isExternal =
			href?.startsWith("http://") || href?.startsWith("https://");

		return (
			<a
				href={href}
				{...props}
				{...(isExternal && {
					target: "_blank",
					rel: "noopener noreferrer",
				})}
				className="text-primary hover:underline"
			>
				{children}
				{isExternal && <span className="sr-only"> {opensInNewWindowText}</span>}
			</a>
		);
	};
};

interface InsightsProps {
	readonly projectId: string;
}

export function Insights({ projectId }: InsightsProps) {
	const { t } = useTranslation(["common", "insights", "navigation"]);
	const session = useInsightsStore((state) => state.session);
	const sessions = useInsightsStore((state) => state.sessions);
	const status = useInsightsStore((state) => state.status);
	const streamingContent = useInsightsStore((state) => state.streamingContent);
	const currentTool = useInsightsStore((state) => state.currentTool);
	const isLoadingSessions = useInsightsStore(
		(state) => state.isLoadingSessions,
	);
	const currentExplanation = useInsightsStore(
		(state) => state.currentExplanation,
	);
	const learningModeEnabled = useInsightsStore(
		(state) => state.learningModeEnabled,
	);
	const setLearningModeEnabled = useInsightsStore(
		(state) => state.setLearningModeEnabled,
	);

	// Create markdown components with translated accessibility text
	const markdownComponents = useMemo(
		() => ({
			a: createSafeLink(t("accessibility.opensInNewWindow")),
		}),
		[t],
	);

	const [inputValue, setInputValue] = useState("");
	const [creatingTask, setCreatingTask] = useState<string | null>(null);
	const [taskCreated, setTaskCreated] = useState<Set<string>>(new Set());
	// A suggestion already on the board stays "created" when the page is
	// opened again (the set above lives only as long as the page): offering it
	// again made a second card of the same task.
	const tasks = useTaskStore((state) => state.tasks);
	const titlesOnBoard = useMemo(
		() =>
			new Set(
				tasks
					.filter((task) => task.metadata?.sourceType === "insights")
					.map((task) => task.title),
			),
		[tasks],
	);
	const [taskFailed, setTaskFailed] = useState<string | null>(null);
	const [showSidebar, setShowSidebar] = useState(true);
	const [isUserAtBottom, setIsUserAtBottom] = useState(true);

	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const scrollAreaRef = useRef<HTMLDivElement>(null);

	// Scroll threshold in pixels - user is considered "at bottom" if within this distance
	const SCROLL_BOTTOM_THRESHOLD = 100;

	// Check if user is near the bottom of scroll area
	const checkIfAtBottom = useCallback((viewport: HTMLElement) => {
		const { scrollTop, scrollHeight, clientHeight } = viewport;
		return scrollHeight - scrollTop - clientHeight <= SCROLL_BOTTOM_THRESHOLD;
	}, []);

	// Set up scroll listener and check initial position after mount
	useEffect(() => {
		// Find the Radix ScrollArea viewport via DOM query to avoid setState-in-ref loops
		const viewport = scrollAreaRef.current?.querySelector(
			"[data-radix-scroll-area-viewport]",
		) as HTMLElement | null;
		if (!viewport) return;
		setIsUserAtBottom(checkIfAtBottom(viewport));
		const onScroll = () => setIsUserAtBottom(checkIfAtBottom(viewport));
		viewport.addEventListener("scroll", onScroll, { passive: true });
		return () => viewport.removeEventListener("scroll", onScroll);
	}, [checkIfAtBottom]);

	// Listeners are registered for the whole session in
	// stores/global-listeners.ts — this only loads the session.
	useEffect(() => {
		loadInsightsSession(projectId);
	}, [projectId]);
	// A server project's conversations show a teammate's change at once.
	useServerViewLive(projectId, "insights");

	// Smart auto-scroll: follow a new message and the streamed answer, only
	// while the user is at the bottom, so reading an earlier message is not
	// yanked back down during a response.
	const messageCount = session?.messages?.length ?? 0;
	useEffect(() => {
		if (!isUserAtBottom || (messageCount === 0 && !streamingContent)) return;
		const viewport = scrollAreaRef.current?.querySelector(
			"[data-radix-scroll-area-viewport]",
		) as HTMLElement | null;
		if (viewport) viewport.scrollTop = viewport.scrollHeight;
	}, [isUserAtBottom, messageCount, streamingContent]);

	// Focus textarea on mount
	useEffect(() => {
		textareaRef.current?.focus();
	}, []);

	const handleSend = () => {
		const message = inputValue.trim();
		if (!message || status.phase === "thinking" || status.phase === "streaming")
			return;

		setInputValue("");
		sendMessage(projectId, message);
		setIsUserAtBottom(true); // Resume auto-scroll when user sends a message
	};

	const handleKeyDown = (e: React.KeyboardEvent) => {
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			handleSend();
		}
	};

	const handleNewSession = async () => {
		await newSession(projectId);
		setTaskCreated(new Set());
		textareaRef.current?.focus();
	};

	const handleSelectSession = async (sessionId: string) => {
		if (sessionId !== session?.id) {
			await switchSession(projectId, sessionId);
		}
	};

	const handleDeleteSession = async (sessionId: string): Promise<boolean> => {
		return await deleteSession(projectId, sessionId);
	};

	const handleRenameSession = async (
		sessionId: string,
		newTitle: string,
	): Promise<boolean> => {
		return await renameSession(projectId, sessionId, newTitle);
	};

	/** Only offered for a message that suggests a task. */
	const handleCreateTask = async (
		message: InsightsChatMessage,
		suggested: NonNullable<InsightsChatMessage["suggestedTask"]>,
	) => {
		setCreatingTask(message.id);
		setTaskFailed(null);
		try {
			const task = await createTaskFromSuggestion(
				projectId,
				suggested.title,
				suggested.description,
				suggested.metadata,
			);
			if (!task) throw new Error("no task");
			setTaskCreated((prev) => new Set(prev).add(message.id));
			// Reload tasks to show the new task in the kanban
			loadTasks(projectId);
		} catch {
			setTaskFailed(message.id);
		} finally {
			setCreatingTask(null);
		}
	};

	const handleModelConfigChange = async (config: InsightsModelConfig) => {
		// If we have a session, persist the config
		if (session?.id) {
			await updateModelConfig(projectId, session.id, config);
		}
	};

	const isLoading = status.phase === "thinking" || status.phase === "streaming";
	const messages = session?.messages || [];
	// Server mode: a teammate's conversation is read, not written.
	const readOnly = session?.readOnly === true;

	return (
		<ModuleStage data-testid="insights-view">
			<ModuleHeader
				kicker={t("navigation:groups.explore")}
				title={t("insights:title")}
				description={t("insights:description")}
				icon={Sparkles}
				actions={
					<>
						<CharterButton
							size="sm"
							variant="ghost"
							icon={showSidebar ? PanelLeftClose : PanelLeft}
							onClick={() => setShowSidebar(!showSidebar)}
							aria-label={
								showSidebar
									? t("insights:sidebar.hide")
									: t("insights:sidebar.show")
							}
							title={
								showSidebar
									? t("insights:sidebar.hide")
									: t("insights:sidebar.show")
							}
						/>
						<LearningModeToggle
							config={session?.learningModeConfig}
							onConfigChange={async (config) => {
								setLearningModeEnabled(config.enabled);
							}}
							disabled={isLoading}
						/>
						<InsightsModelSelector
							currentConfig={session?.modelConfig}
							onConfigChange={handleModelConfigChange}
							disabled={isLoading}
						/>
						<CharterButton size="sm" icon={Plus} onClick={handleNewSession}>
							{t("insights:actions.newChat")}
						</CharterButton>
					</>
				}
			/>

			<div className="relative z-[1] mx-5 mb-3 flex min-h-0 flex-1 gap-3">
				{showSidebar && (
					<ChatHistorySidebar
						sessions={sessions}
						currentSessionId={session?.id || null}
						isLoading={isLoadingSessions}
						onNewSession={handleNewSession}
						onSelectSession={handleSelectSession}
						onDeleteSession={handleDeleteSession}
						onRenameSession={handleRenameSession}
					/>
				)}

				<div className="wp-card flex min-w-0 flex-1 flex-col overflow-hidden">
					<ScrollArea ref={scrollAreaRef} className="flex-1 px-6 py-4">
						{messages.length === 0 && !streamingContent ? (
							<div className="flex h-full items-center justify-center py-10">
								<EmptyStage
									icon={MessageSquare}
									title={t("insights:welcome.title")}
									action={
										<Chips>
											{[
												t("insights:suggestions.architecture"),
												t("insights:suggestions.quality"),
												t("insights:suggestions.features"),
												t("insights:suggestions.security"),
											].map((suggestion) => (
												<Chip
													key={suggestion}
													dot={false}
													onClick={() => {
														setInputValue(suggestion);
														textareaRef.current?.focus();
													}}
												>
													{suggestion}
												</Chip>
											))}
										</Chips>
									}
								>
									{t("insights:welcome.description")}
								</EmptyStage>
							</div>
						) : (
							<div className="space-y-6">
								{messages.map((message) => (
									<MessageBubble
										key={message.id}
										message={message}
										markdownComponents={markdownComponents}
										onCreateTask={(suggested) =>
											handleCreateTask(message, suggested)
										}
										isCreatingTask={creatingTask === message.id}
										taskCreated={
											taskCreated.has(message.id) ||
											(!!message.suggestedTask &&
												titlesOnBoard.has(message.suggestedTask.title))
										}
										taskFailed={taskFailed === message.id}
									/>
								))}

								{(streamingContent || currentTool || currentExplanation) && (
									<div className="flex gap-3">
										<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
											<Bot className="h-4 w-4 text-primary" />
										</div>
										<div className="flex-1 space-y-3">
											<div className="mb-1 text-sm font-medium text-foreground">
												{t("insights:messages.assistant")}
											</div>
											{streamingContent && (
												<div className="prose prose-sm dark:prose-invert max-w-none">
													<ReactMarkdown
														remarkPlugins={[remarkGfm]}
														components={markdownComponents}
													>
														{streamingContent}
													</ReactMarkdown>
												</div>
											)}
											{currentTool && (
												<ToolIndicator
													name={currentTool.name}
													input={currentTool.input}
												/>
											)}
											{currentExplanation && learningModeEnabled && (
												<LearningExplanationCard
													explanation={currentExplanation}
													defaultExpanded={true}
												/>
											)}
										</div>
									</div>
								)}

								{status.phase === "thinking" &&
									!streamingContent &&
									!currentTool && (
										<ScanLine label={t("insights:status.thinking")} />
									)}

								{status.phase === "error" && status.error && (
									<Notice tone="red" icon={AlertCircle} role="alert">
										{status.error}
									</Notice>
								)}
							</div>
						)}
					</ScrollArea>
				</div>
			</div>

			<Composer
				prompt={
					<Textarea
						ref={textareaRef}
						value={inputValue}
						onChange={(e) => setInputValue(e.target.value)}
						onKeyDown={handleKeyDown}
						placeholder={
							readOnly
								? t("insights:input.readOnly", {
										name: session?.ownerName ?? "?",
									})
								: t("insights:input.placeholder")
						}
						aria-label={t("insights:input.placeholder")}
						className="min-h-[64px] flex-1 resize-none"
						disabled={isLoading || readOnly}
					/>
				}
				actions={
					<CharterButton
						variant="primary"
						icon={isLoading ? Loader2 : Send}
						busy={isLoading}
						onClick={handleSend}
						disabled={!inputValue.trim() || isLoading || readOnly}
					>
						{t("insights:actions.send")}
					</CharterButton>
				}
				hint={t("insights:input.hint")}
			/>
		</ModuleStage>
	);
}

interface MessageBubbleProps {
	readonly message: InsightsChatMessage;
	readonly markdownComponents: Components;
	readonly onCreateTask: (
		suggested: NonNullable<InsightsChatMessage["suggestedTask"]>,
	) => void;
	readonly isCreatingTask: boolean;
	readonly taskCreated: boolean;
	readonly taskFailed: boolean;
}

function MessageBubble({
	message,
	markdownComponents,
	onCreateTask,
	isCreatingTask,
	taskCreated,
	taskFailed,
}: MessageBubbleProps) {
	const { t } = useTranslation(["common", "insights", "tasks"]);
	const isUser = message.role === "user";
	const suggested = message.suggestedTask;

	const buttonContent = (() => {
		if (isCreatingTask) {
			return (
				<>
					<Loader2 className="mr-2 h-4 w-4 animate-spin" />
					{t("insights:tasks.creating")}
				</>
			);
		}
		if (taskCreated) {
			return (
				<>
					<CheckCircle2 className="mr-2 h-4 w-4" />
					{t("insights:tasks.created")}
				</>
			);
		}
		return (
			<>
				<Plus className="mr-2 h-4 w-4" />
				{t("insights:tasks.create")}
			</>
		);
	})();

	return (
		<div className="flex gap-3">
			<div
				className={cn(
					"flex h-8 w-8 shrink-0 items-center justify-center rounded-full",
					isUser ? "bg-muted" : "bg-primary/10",
				)}
			>
				{isUser ? (
					<User className="h-4 w-4 text-muted-foreground" />
				) : (
					<Bot className="h-4 w-4 text-primary" />
				)}
			</div>
			<div className="flex-1 space-y-2">
				<div className="text-sm font-medium text-foreground">
					{isUser
						? t("insights:messages.you")
						: t("insights:messages.assistant")}
				</div>
				<div className="prose prose-sm dark:prose-invert max-w-none">
					<ReactMarkdown
						remarkPlugins={[remarkGfm]}
						components={markdownComponents}
					>
						{message.content}
					</ReactMarkdown>
				</div>

				{/* Tool usage history for assistant messages */}
				{!isUser && message.toolsUsed && message.toolsUsed.length > 0 && (
					<ToolUsageHistory tools={message.toolsUsed} />
				)}

				{/* Task suggestion card */}
				{suggested && (
					<Card className="mt-3 border-primary/20 bg-primary/5">
						<CardContent className="p-4">
							<div className="mb-2 flex items-center gap-2">
								<Sparkles className="h-4 w-4 text-primary" />
								<span className="text-sm font-medium text-primary">
									{t("insights:tasks.suggested")}
								</span>
							</div>
							<h4 className="mb-2 font-medium text-foreground">
								{suggested.title}
							</h4>
							<p className="mb-3 text-sm text-muted-foreground">
								{suggested.description}
							</p>
							{suggested.metadata && (
								<div className="mb-3 flex flex-wrap gap-2">
									{suggested.metadata.category && (
										<Badge
											variant="outline"
											className={cn(
												"text-xs",
												TASK_CATEGORY_COLORS[
													suggested.metadata.category
												],
											)}
										>
											{t(
												`tasks:form.classification.values.category.${suggested.metadata.category}`,
												{ defaultValue: suggested.metadata.category },
											)}
										</Badge>
									)}
									{suggested.metadata.complexity && (
										<Badge
											variant="outline"
											className={cn(
												"text-xs",
												TASK_COMPLEXITY_COLORS[
													suggested.metadata.complexity
												],
											)}
										>
											{t(
												`tasks:form.classification.values.complexity.${suggested.metadata.complexity}`,
												{ defaultValue: suggested.metadata.complexity },
											)}
										</Badge>
									)}
								</div>
							)}
							<Button
								size="sm"
								onClick={() => onCreateTask(suggested)}
								disabled={isCreatingTask || taskCreated}
							>
								{buttonContent}
							</Button>
							{taskFailed && (
								<p role="alert" className="mt-2 text-xs text-destructive">
									{t("insights:tasks.createFailed")}
								</p>
							)}
						</CardContent>
					</Card>
				)}
			</div>
		</div>
	);
}

// Tool usage history component for showing tools used in completed messages
interface ToolUsageHistoryProps {
	readonly tools: Array<{
		readonly name: string;
		readonly input?: string;
		readonly timestamp: Date;
	}>;
}

function ToolUsageHistory({ tools }: ToolUsageHistoryProps) {
	const { t } = useTranslation(["common", "insights"]);
	const [expanded, setExpanded] = useState(false);

	// Group tools by name for summary
	const toolCounts = tools.reduce(
		(acc, tool) => {
			acc[tool.name] = (acc[tool.name] || 0) + 1;
			return acc;
		},
		{} as Record<string, number>,
	);

	const getToolIcon = (toolName: string) => {
		switch (toolName) {
			case "Read":
				return FileText;
			case "Glob":
				return FolderSearch;
			case "Grep":
				return Search;
			default:
				return FileText;
		}
	};

	const getToolColor = (toolName: string) => {
		switch (toolName) {
			case "Read":
				return "text-blue-500";
			case "Glob":
				return "text-warning";
			case "Grep":
				return "text-success";
			default:
				return "text-muted-foreground";
		}
	};

	return (
		<div className="mt-2">
			<button
				type="button"
				onClick={() => setExpanded(!expanded)}
				className="flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
			>
				<span className="flex items-center gap-1">
					{Object.entries(toolCounts).map(([name, count]) => {
						const Icon = getToolIcon(name);
						return (
							<span
								key={name}
								className={cn("flex items-center gap-0.5", getToolColor(name))}
							>
								<Icon className="h-3 w-3" />
								<span>{count}</span>
							</span>
						);
					})}
				</span>
				<span>
					{tools.length}{" "}
					{tools.length === 1
						? t("insights:tools.tool")
						: t("insights:tools.tools")}{" "}
					{t("insights:tools.used")}
				</span>
				<span className="text-3xs">{expanded ? "▲" : "▼"}</span>
			</button>

			{expanded && (
				<div className="mt-2 space-y-1 rounded-md border border-border bg-muted/30 p-2">
					{tools.map((tool) => {
						const Icon = getToolIcon(tool.name);
						return (
							<div
								// The same tool is often used several times in a row.
								key={`${tool.name}:${tool.input ?? ""}:${String(tool.timestamp)}`}
								className="flex items-center gap-2 text-xs"
							>
								<Icon
									className={cn("h-3 w-3 shrink-0", getToolColor(tool.name))}
								/>
								<span className="font-medium">{tool.name}</span>
								{tool.input && (
									<span className="text-muted-foreground truncate max-w-[250px]">
										{tool.input}
									</span>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

// Tool indicator component for showing what the AI is currently doing
interface ToolIndicatorProps {
	readonly name: string;
	readonly input?: string;
}

function ToolIndicator({ name, input }: ToolIndicatorProps) {
	const { t } = useTranslation(["common", "insights"]);
	// Get friendly name and icon for each tool
	const getToolInfo = (toolName: string) => {
		switch (toolName) {
			case "Read":
				return {
					icon: FileText,
					label: t("insights:tools.read"),
					color: "text-blue-500 bg-blue-500/10",
				};
			case "Glob":
				return {
					icon: FolderSearch,
					label: t("insights:tools.searching"),
					color: "text-warning bg-warning/10",
				};
			case "Grep":
				return {
					icon: Search,
					label: t("insights:tools.searchingCode"),
					color: "text-success bg-success/10",
				};
			default:
				return {
					icon: Loader2,
					label: toolName,
					color: "text-primary bg-primary/10",
				};
		}
	};

	const { icon: Icon, label, color } = getToolInfo(name);

	return (
		<div
			className={cn(
				"mt-2 inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm",
				color,
			)}
		>
			<Icon className="h-4 w-4 animate-pulse" />
			<span className="font-medium">{label}</span>
			{input && (
				<span className="text-muted-foreground truncate max-w-[300px]">
					{input}
				</span>
			)}
		</div>
	);
}
