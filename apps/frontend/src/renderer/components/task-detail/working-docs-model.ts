/**
 * What the task detail's "Documents de travail" tab shows of the spec folder.
 *
 * The spec folder holds what the agents prepared to do the task: the request
 * (`requirements.json`), the specification (`spec.md`), the plan
 * (`implementation_plan.json`), the code context, the complexity, and the
 * reports and notes any provider writes along the way. Every file is shown:
 * the known ones under a clear name and a short description, in the group
 * that says what they are for, the others under their own file name.
 *
 * Nothing here reads the disk: the component lists the folder and reads a
 * file through the IPC, this module only names, groups and parses.
 */

/** The groups of the tab, in display order. */
export type WorkingDocGroup = "request" | "approach" | "other";

export const WORKING_DOC_GROUPS: readonly WorkingDocGroup[] = [
	"request",
	"approach",
	"other",
];

/** How a document can be shown besides its raw text. */
export type WorkingDocReadable = "plan" | "request" | "markdown" | "json";

/** The icon of a document in the list. */
export type WorkingDocIcon =
	| "request"
	| "spec"
	| "plan"
	| "context"
	| "complexity"
	| "report"
	| "markdown"
	| "json"
	| "text"
	| "binary";

interface KnownDoc {
	/** i18n id under `tasks:files.docs.<id>`. */
	id: string;
	group: WorkingDocGroup;
	icon: WorkingDocIcon;
	readable?: WorkingDocReadable;
}

/**
 * Files the pipeline writes in every spec folder, whatever the provider.
 * Keyed by file name at the folder's root.
 */
const KNOWN_DOCS: Record<string, KnownDoc> = {
	"requirements.json": {
		id: "request",
		group: "request",
		icon: "request",
		readable: "request",
	},
	"spec.md": { id: "spec", group: "request", icon: "spec" },
	"FOLLOWUP_REQUEST.md": {
		id: "followup",
		group: "request",
		icon: "request",
	},
	"HUMAN_INPUT.md": { id: "humanInput", group: "request", icon: "request" },
	"implementation_plan.json": {
		id: "plan",
		group: "approach",
		icon: "plan",
		readable: "plan",
	},
	"context.json": { id: "context", group: "approach", icon: "context" },
	"complexity_assessment.json": {
		id: "complexity",
		group: "approach",
		icon: "complexity",
	},
	"research.json": { id: "research", group: "approach", icon: "context" },
	"project_index.json": {
		id: "projectIndex",
		group: "approach",
		icon: "context",
	},
	"qa_report.md": { id: "qaReport", group: "other", icon: "report" },
	"QA_FIX_REQUEST.md": { id: "qaFixRequest", group: "other", icon: "report" },
	"MANUAL_TEST_PLAN.md": {
		id: "manualTestPlan",
		group: "other",
		icon: "report",
	},
	"task_metadata.json": { id: "metadata", group: "other", icon: "json" },
};

/** Order of the known documents inside their group. */
const KNOWN_ORDER = Object.keys(KNOWN_DOCS);

/** File types never read as text: shown by name with a notice. */
const BINARY_EXTENSIONS = new Set([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".bmp",
	".ico",
	".tif",
	".tiff",
	".pdf",
	".zip",
	".gz",
	".tgz",
	".tar",
	".7z",
	".rar",
	".exe",
	".dll",
	".so",
	".dylib",
	".bin",
	".woff",
	".woff2",
	".ttf",
	".otf",
	".mp3",
	".mp4",
	".wav",
	".webm",
	".mov",
	".sqlite",
	".db",
	".pyc",
	".class",
	".jar",
]);

const MARKDOWN_EXTENSIONS = [".md", ".markdown", ".mdx"];

export interface WorkingDocFile {
	/** Absolute path, as the folder listing gave it, to read the file. */
	path: string;
	/** Path inside the spec folder, with "/" separators. */
	relPath: string;
}

export interface WorkingDoc extends WorkingDocFile {
	/** The file's own name (last part of `relPath`). */
	fileName: string;
	/** i18n id under `tasks:files.docs.<id>`, or null: shown by file name. */
	knownId: string | null;
	group: WorkingDocGroup;
	icon: WorkingDocIcon;
	/** The readable view it offers, or null: raw text only. */
	readable: WorkingDocReadable | null;
	/** Never read: an image, an archive, a database… */
	binary: boolean;
}

function extensionOf(fileName: string): string {
	const dot = fileName.lastIndexOf(".");
	return dot > 0 ? fileName.slice(dot).toLowerCase() : "";
}

/** Name, group, icon and readable view of one file of the spec folder. */
export function describeWorkingDoc(file: WorkingDocFile): WorkingDoc {
	const relPath = file.relPath.replaceAll("\\", "/");
	const fileName = relPath.split("/").pop() as string;
	const ext = extensionOf(fileName);
	const binary = BINARY_EXTENSIONS.has(ext);
	const isMarkdown = MARKDOWN_EXTENSIONS.includes(ext);
	const isJson = ext === ".json";
	// Known names count only at the folder's root: a `spec.md` in a
	// subfolder is some other note.
	const known = relPath.includes("/") ? undefined : KNOWN_DOCS[relPath];
	const fallbackReadable: WorkingDocReadable | null = isMarkdown
		? "markdown"
		: isJson
			? "json"
			: null;
	const fallbackIcon: WorkingDocIcon = binary
		? "binary"
		: isMarkdown
			? "markdown"
			: isJson
				? "json"
				: "text";
	return {
		path: file.path,
		relPath,
		fileName,
		knownId: known?.id ?? null,
		group: known?.group ?? "other",
		icon: known?.icon ?? fallbackIcon,
		readable: binary ? null : (known?.readable ?? fallbackReadable),
		binary,
	};
}

/**
 * The tab's groups, in order, each with its documents: known documents in
 * the pipeline's order, then the others by path (root files before
 * subfolders). Empty groups are left out.
 */
export function groupWorkingDocs(
	files: WorkingDocFile[],
): { group: WorkingDocGroup; docs: WorkingDoc[] }[] {
	const docs = files.map(describeWorkingDoc);
	const rank = (doc: WorkingDoc) =>
		doc.knownId === null ? KNOWN_ORDER.length : KNOWN_ORDER.indexOf(doc.relPath);
	const depth = (doc: WorkingDoc) => doc.relPath.split("/").length;
	docs.sort(
		(a, b) =>
			rank(a) - rank(b) ||
			depth(a) - depth(b) ||
			a.relPath.localeCompare(b.relPath),
	);
	return WORKING_DOC_GROUPS.map((group) => ({
		group,
		docs: docs.filter((doc) => doc.group === group),
	})).filter((entry) => entry.docs.length > 0);
}

/**
 * True when text read as UTF-8 is in fact binary: a NUL character, or a
 * good share of replacement characters (bytes that are not UTF-8).
 */
export function looksBinary(content: string): boolean {
	if (content.includes("\u0000")) return true;
	const sample = content.slice(0, 4096);
	if (sample.length === 0) return false;
	let replaced = 0;
	for (const char of sample) if (char === "�") replaced += 1;
	return replaced / sample.length > 0.1;
}

/** The main process refuses files over its read limit with this message. */
export function isTooLargeError(message: string): boolean {
	return /too large/i.test(message);
}

// ---------------------------------------------------------------------------
// Readable views: parse leniently, a field of the wrong type is left out.
// ---------------------------------------------------------------------------

function asText(value: unknown): string | null {
	return typeof value === "string" && value.trim() !== "" ? value : null;
}

function asTextList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return value
		.map((item) =>
			typeof item === "string"
				? item
				: item && typeof item === "object"
					? (asText((item as Record<string, unknown>).description) ??
						asText((item as Record<string, unknown>).text) ??
						asText((item as Record<string, unknown>).name))
					: null,
		)
		.filter((item): item is string => item !== null && item.trim() !== "");
}

function parseObject(content: string): Record<string, unknown> | null {
	try {
		const value: unknown = JSON.parse(content);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

export type PlanStepStatus =
	| "pending"
	| "in_progress"
	| "completed"
	| "blocked"
	| "failed";

const STEP_STATUSES = new Set<PlanStepStatus>([
	"pending",
	"in_progress",
	"completed",
	"blocked",
	"failed",
]);

export interface ReadablePlanStep {
	/** Stable React key (two steps may share an id in a hand-edited plan). */
	key: string;
	id: string;
	description: string;
	status: PlanStepStatus;
	/** Files the step changed, or plans to change before it ran. */
	files: string[];
}

export interface ReadablePlan {
	title: string | null;
	phases: { key: string; name: string | null; steps: ReadablePlanStep[] }[];
	finalAcceptance: string[];
	stepCount: number;
	updatedAt: string | null;
}

/** The plan as phases of steps, or null when the file is not a plan. */
export function parsePlan(content: string): ReadablePlan | null {
	const plan = parseObject(content);
	if (!plan) return null;
	const rawPhases = Array.isArray(plan.phases) ? plan.phases : [];
	const phases = rawPhases
		.filter(
			(phase): phase is Record<string, unknown> =>
				!!phase && typeof phase === "object",
		)
		.map((phase, phaseIndex) => {
			const rawSteps = Array.isArray(phase.subtasks)
				? phase.subtasks
				: Array.isArray(phase.chunks)
					? phase.chunks
					: [];
			const steps = rawSteps
				.filter(
					(step): step is Record<string, unknown> =>
						!!step && typeof step === "object",
				)
				.map((step, index): ReadablePlanStep => {
					const status = String(step.status ?? "pending") as PlanStepStatus;
					const changed = asTextList(step.files_changed);
					return {
						key: `${phaseIndex}.${index}`,
						id: asText(step.id) ?? String(index + 1),
						description:
							asText(step.description) ?? asText(step.title) ?? "",
						status: STEP_STATUSES.has(status) ? status : "pending",
						files:
							changed.length > 0
								? changed
								: [
										...asTextList(step.files_to_create),
										...asTextList(step.files_to_modify),
										...asTextList(step.files),
									],
					};
				});
			return {
				key: `p${phaseIndex}`,
				name: asText(phase.name) ?? asText(phase.title),
				steps,
			};
		});
	return {
		title: asText(plan.feature) ?? asText(plan.title),
		phases,
		finalAcceptance: asTextList(plan.final_acceptance),
		stepCount: phases.reduce((sum, phase) => sum + phase.steps.length, 0),
		updatedAt: asText(plan.updated_at),
	};
}

export interface ReadableRequest {
	description: string | null;
	workflowType: string | null;
	acceptanceCriteria: string[];
	additionalContext: string | null;
	attachments: string[];
	/** Every other field, shown as data under the known ones. */
	rest: Record<string, unknown>;
}

const REQUEST_FIELDS = new Set([
	"task_description",
	"display_description",
	"description",
	"workflow_type",
	"acceptance_criteria",
	"additional_context",
	"attached_images",
]);

/** The request's fields, or null when the file is not a JSON object. */
export function parseRequest(content: string): ReadableRequest | null {
	const request = parseObject(content);
	if (!request) return null;
	const rest: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(request)) {
		if (!REQUEST_FIELDS.has(key)) rest[key] = value;
	}
	const attachments = Array.isArray(request.attached_images)
		? request.attached_images
				.map((image) =>
					image && typeof image === "object"
						? asText((image as Record<string, unknown>).filename)
						: asText(image),
				)
				.filter((name): name is string => name !== null)
		: [];
	return {
		// `task_description` is what the agents read; `display_description`
		// keeps the rich HTML for the board and is not shown here.
		description:
			asText(request.task_description) ?? asText(request.description),
		workflowType: asText(request.workflow_type),
		acceptanceCriteria: asTextList(request.acceptance_criteria),
		additionalContext: asText(request.additional_context),
		attachments,
		rest,
	};
}

/** Parsed JSON for the generic readable view, or undefined when invalid. */
export function parseJson(content: string): unknown {
	try {
		return JSON.parse(content);
	} catch {
		return undefined;
	}
}
