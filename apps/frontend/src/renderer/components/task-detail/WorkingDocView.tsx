/**
 * The readable view of a working document (tab « Documents de travail »):
 * the plan as phases of steps, the request as its fields, a Markdown note
 * rendered, any other JSON as labelled values. The raw text stays one click
 * away (`mode="raw"`).
 *
 * The documents are written by agents from the task's text and the target
 * repository: data, never markup to trust. Markdown is rendered without raw
 * HTML, links stay text and images are not fetched.
 */
import {
	CheckCircle2,
	Circle,
	CircleAlert,
	CircleSlash,
	Loader2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "../../lib/utils";
import {
	type PlanStepStatus,
	parseJson,
	parsePlan,
	parseRequest,
	type WorkingDoc,
} from "./working-docs-model";

export type WorkingDocMode = "readable" | "raw";

interface WorkingDocViewProps {
	doc: WorkingDoc;
	content: string;
	mode: WorkingDocMode;
}

const MARKDOWN_CLASS = cn(
	"prose prose-sm max-w-none p-4",
	"prose-headings:text-foreground prose-headings:font-semibold",
	"prose-p:text-foreground prose-li:text-foreground prose-strong:text-foreground",
	"prose-td:text-foreground prose-th:text-foreground prose-hr:border-border",
	"prose-blockquote:text-muted-foreground prose-blockquote:border-border",
	"prose-code:text-foreground prose-code:before:content-none prose-code:after:content-none",
	"prose-pre:bg-muted prose-pre:text-foreground",
	"prose-a:text-primary prose-a:no-underline",
);

/** Links stay text: a document is data, not a way out of the app. */
const MARKDOWN_COMPONENTS: Components = {
	a: ({ children }) => <span className="text-primary">{children}</span>,
	// Never fetched: a remote image would tell its server the document was read.
	img: ({ alt }) => (
		<span className="text-muted-foreground italic">{alt}</span>
	),
};

export function MarkdownDoc({ content }: { content: string }) {
	return (
		<div className={MARKDOWN_CLASS}>
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				components={MARKDOWN_COMPONENTS}
				skipHtml
			>
				{content}
			</ReactMarkdown>
		</div>
	);
}

function RawDoc({ doc, content }: { doc: WorkingDoc; content: string }) {
	let text = content;
	if (doc.relPath.endsWith(".json")) {
		const value = parseJson(content);
		if (value !== undefined) text = JSON.stringify(value, null, 2);
	}
	return (
		<pre className="text-xs font-mono text-foreground whitespace-pre-wrap break-words p-4">
			{text}
		</pre>
	);
}

const STEP_ICON: Record<PlanStepStatus, ReactNode> = {
	completed: <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />,
	in_progress: (
		<Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
	),
	pending: <Circle className="h-4 w-4 shrink-0 text-muted-foreground" />,
	blocked: <CircleSlash className="h-4 w-4 shrink-0 text-warning" />,
	failed: <CircleAlert className="h-4 w-4 shrink-0 text-destructive" />,
};

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="rounded-lg border border-border bg-card">
			<h4 className="border-b border-border px-3 py-2 text-xs font-semibold text-foreground">
				{title}
			</h4>
			<div className="px-3 py-2">{children}</div>
		</section>
	);
}

function PlanDoc({ content }: { content: string }) {
	const { t } = useTranslation(["tasks"]);
	const plan = parsePlan(content) as NonNullable<ReturnType<typeof parsePlan>>;
	return (
		<div className="space-y-3 p-4">
			{plan.title && (
				<p className="text-sm font-semibold text-foreground">{plan.title}</p>
			)}
			<p className="text-xs text-muted-foreground">
				{t("tasks:files.readable.planSummary", {
					phases: t("tasks:files.readable.phases", {
						count: plan.phases.length,
					}),
					steps: t("tasks:files.readable.steps", { count: plan.stepCount }),
				})}
			</p>
			{plan.phases.length === 0 ? (
				<p className="text-xs italic text-muted-foreground">
					{t("tasks:files.readable.noPhases")}
				</p>
			) : (
				plan.phases.map((phase, phaseIndex) => (
					<Section
						key={phase.key}
						title={
							phase.name
								? t("tasks:files.readable.phaseTitle", {
										number: phaseIndex + 1,
										name: phase.name,
									})
								: t("tasks:files.readable.phaseNumber", {
										number: phaseIndex + 1,
									})
						}
					>
						{phase.steps.length === 0 ? (
							<p className="text-xs italic text-muted-foreground">
								{t("tasks:files.readable.noSteps")}
							</p>
						) : (
							<ul className="divide-y divide-border">
								{phase.steps.map((step) => (
									<li
										key={step.key}
										className="flex items-start gap-2 py-2"
									>
										<span
											className="mt-0.5"
											title={t(`tasks:files.readable.status.${step.status}`)}
										>
											{STEP_ICON[step.status]}
										</span>
										<span className="min-w-0 flex-1">
											<span className="block text-xs text-foreground">
												{step.description || step.id}
											</span>
											{step.files.length > 0 && (
												<span className="mt-1 flex flex-wrap gap-1">
													{step.files.map((file) => (
														<code
															key={file}
															className="rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground"
														>
															{file}
														</code>
													))}
												</span>
											)}
										</span>
									</li>
								))}
							</ul>
						)}
					</Section>
				))
			)}
			{plan.finalAcceptance.length > 0 && (
				<Section title={t("tasks:files.readable.finalAcceptance")}>
					<ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
						{plan.finalAcceptance.map((item) => (
							<li key={item}>{item}</li>
						))}
					</ul>
				</Section>
			)}
		</div>
	);
}

function RequestDoc({ content }: { content: string }) {
	const { t } = useTranslation(["tasks"]);
	const request = parseRequest(content) as NonNullable<
		ReturnType<typeof parseRequest>
	>;
	const hasRest = Object.keys(request.rest).length > 0;
	return (
		<div className="space-y-3 p-4">
			{request.workflowType && (
				<p className="text-xs text-muted-foreground">
					{t("tasks:files.readable.workflowType", {
						type: request.workflowType,
					})}
				</p>
			)}
			<Section title={t("tasks:files.readable.description")}>
				{request.description ? (
					<div className="-m-4">
						<MarkdownDoc content={request.description} />
					</div>
				) : (
					<p className="text-xs italic text-muted-foreground">
						{t("tasks:files.readable.noDescription")}
					</p>
				)}
			</Section>
			{request.acceptanceCriteria.length > 0 && (
				<Section title={t("tasks:files.readable.acceptanceCriteria")}>
					<ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
						{request.acceptanceCriteria.map((item) => (
							<li key={item}>{item}</li>
						))}
					</ul>
				</Section>
			)}
			{request.additionalContext && (
				<Section title={t("tasks:files.readable.additionalContext")}>
					<p className="whitespace-pre-wrap text-xs text-foreground">
						{request.additionalContext}
					</p>
				</Section>
			)}
			{request.attachments.length > 0 && (
				<Section title={t("tasks:files.readable.attachments")}>
					<ul className="space-y-1">
						{request.attachments.map((name) => (
							<li key={name}>
								<code className="text-3xs text-muted-foreground">{name}</code>
							</li>
						))}
					</ul>
				</Section>
			)}
			{hasRest && (
				<Section title={t("tasks:files.readable.otherFields")}>
					<JsonValue value={request.rest} depth={0} />
				</Section>
			)}
		</div>
	);
}

/** A static list's items with a stable key each (the list never reorders). */
function keyedItems(values: unknown[]): { key: string; item: unknown }[] {
	const keyed: { key: string; item: unknown }[] = [];
	for (const item of values) keyed.push({ key: `i${keyed.length}`, item });
	return keyed;
}

/** Deeper than this, a value is shown as its JSON text. */
const MAX_JSON_DEPTH = 4;

function JsonValue({ value, depth }: { value: unknown; depth: number }) {
	if (value === null || value === undefined) {
		return <span className="text-xs text-muted-foreground">—</span>;
	}
	if (typeof value !== "object") {
		return (
			<span className="whitespace-pre-wrap break-words text-xs text-foreground">
				{String(value)}
			</span>
		);
	}
	if (depth >= MAX_JSON_DEPTH) {
		return (
			<code className="whitespace-pre-wrap break-all text-3xs text-muted-foreground">
				{JSON.stringify(value)}
			</code>
		);
	}
	if (Array.isArray(value)) {
		if (value.length === 0) {
			return <span className="text-xs text-muted-foreground">—</span>;
		}
		return (
			<ol className="list-decimal space-y-1 pl-4">
				{keyedItems(value).map(({ key, item }) => (
					<li key={key} className="text-xs">
						<JsonValue value={item} depth={depth + 1} />
					</li>
				))}
			</ol>
		);
	}
	const entries = Object.entries(value as Record<string, unknown>);
	if (entries.length === 0) {
		return <span className="text-xs text-muted-foreground">—</span>;
	}
	return (
		<dl className="space-y-1.5">
			{entries.map(([key, item]) => (
				<div key={key} className={cn(depth > 0 && "pl-1")}>
					<dt>
						<code className="text-3xs font-semibold text-muted-foreground">
							{key}
						</code>
					</dt>
					<dd className="pl-3">
						<JsonValue value={item} depth={depth + 1} />
					</dd>
				</div>
			))}
		</dl>
	);
}

function JsonDoc({ value }: { value: unknown }) {
	return (
		<div className="p-4">
			<JsonValue value={value} depth={0} />
		</div>
	);
}

/** True when the document can be shown in its readable form. */
export function hasReadableView(doc: WorkingDoc, content: string): boolean {
	switch (doc.readable) {
		case "plan":
			return parsePlan(content) !== null;
		case "request":
			return parseRequest(content) !== null;
		case "json":
			return parseJson(content) !== undefined;
		case "markdown":
			return true;
		default:
			return false;
	}
}

export function WorkingDocView({ doc, content, mode }: WorkingDocViewProps) {
	if (mode === "raw" || !hasReadableView(doc, content)) {
		return <RawDoc doc={doc} content={content} />;
	}
	switch (doc.readable) {
		case "plan":
			return <PlanDoc content={content} />;
		case "request":
			return <RequestDoc content={content} />;
		case "markdown":
			return <MarkdownDoc content={content} />;
		default:
			return <JsonDoc value={parseJson(content)} />;
	}
}
