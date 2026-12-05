/**
 * Pièces jointes images d'une issue Jira, copiées dans la tâche importée.
 *
 * Une capture d'erreur ou une maquette jointe au ticket n'atteignait aucun
 * agent : l'import ne copiait que le titre, la description et les critères.
 * Le runner Jira (`apps/backend/runners/jira/connector_call.py`,
 * `get_image_attachments`) les télécharge avec les identifiants du projet,
 * sur Jira Cloud comme sur Data Center, et ne suit jamais un lien qui quitte
 * l'instance. Elles sont rendues ici au format `ImageAttachment` (base64), ce
 * qui les fait passer par le même chemin qu'une image déposée à la main sur
 * une carte : `TASK_CREATE` les écrit dans `attachments/`, et `docintel` les
 * lit avant la planification. Un export PNG ou SVG de draw.io y est lu comme
 * un schéma, puisqu'il embarque sa source.
 */

import { randomUUID } from "node:crypto";
import type { ImageAttachment } from "../../../shared/types";

/** Même plafond que les pièces jointes Azure DevOps inlinées (le runner l'applique aussi). */
export const MAX_JIRA_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_JIRA_IMAGES = 10;

/** Les types que `TASK_CREATE` accepte d'écrire. */
const ALLOWED_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);

/** Une image telle que le runner la rend. */
export interface JiraImage {
	filename: string;
	mimeType: string;
	size: number;
	data: string;
}

/**
 * Les images du runner en pièces jointes de tâche, préfixées de la clé de
 * l'issue. Une entrée inattendue est ignorée plutôt que d'échouer l'import.
 */
export function toImageAttachments(issueKey: string, images: unknown): ImageAttachment[] {
	const attachments: ImageAttachment[] = [];
	const used = new Set<string>();
	for (const image of Array.isArray(images) ? (images as Partial<JiraImage>[]) : []) {
		const filename = typeof image?.filename === "string" ? image.filename : "";
		const mimeType = typeof image?.mimeType === "string" ? image.mimeType : "";
		const data = typeof image?.data === "string" ? image.data : "";
		const size = Number(image?.size ?? 0);
		if (!filename || !data || !ALLOWED_MIME_TYPES.has(mimeType)) continue;
		if (!Number.isFinite(size) || size <= 0 || size > MAX_JIRA_IMAGE_BYTES) continue;
		attachments.push({
			id: randomUUID(),
			filename: uniqueName(`${issueKey}-${filename}`, used),
			mimeType,
			size,
			data,
		});
		if (attachments.length >= MAX_JIRA_IMAGES) break;
	}
	return attachments;
}

/** Deux pièces jointes du même nom ne s'écrasent pas dans `attachments/`. */
function uniqueName(filename: string, used: Set<string>): string {
	const safe = filename.replace(/[\\/]/g, "_");
	let candidate = safe;
	let index = 2;
	while (used.has(candidate.toLowerCase())) {
		const dot = safe.lastIndexOf(".");
		candidate = dot > 0 ? `${safe.slice(0, dot)}-${index}${safe.slice(dot)}` : `${safe}-${index}`;
		index += 1;
	}
	used.add(candidate.toLowerCase());
	return candidate;
}
