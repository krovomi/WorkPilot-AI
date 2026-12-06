/**
 * The files the build changed; tapping one opens its diff, coloured, so a
 * reviewer can read the work before approving the merge from the phone.
 * On a card the server reads live (`live`), the list is the future pull
 * request as the agent writes it: a file being written is marked, the one
 * it touched last stands out, and a file's diff is asked when it is opened.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { CardChanges, ChangedFile } from "../api/types";
import { Button, Section } from "../ui/components";
import { Icon, type IconName } from "../ui/Icon";
import { RADIUS, SPACE, type Theme, useTheme } from "../ui/theme";
import { Chip } from "../ui/kit";
import type { LiveChanges, LiveFile } from "./live-changes";
import { mono } from "./LongText";
import { type PatchLineKind, patchLines } from "./patch";

const MAX_FILES = 50;

export const FILE_ICONS: Record<ChangedFile["status"], IconName> = {
	added: "file-plus",
	modified: "file-text",
	deleted: "file-minus",
	renamed: "corner-down-right",
};

export function ChangesSection({
	changes,
	onOpenFile,
	live,
	following = false,
	onPatch,
}: {
	changes: CardChanges | null;
	/** Opens a file's full-screen diff, by its place in the list (a card's changes; a pull's stay inline). */
	onOpenFile?: (index: number) => void;
	/** The card's live list, which wins once its workspace exists. */
	live?: LiveChanges | null;
	/** The server's pushes reach the phone. */
	following?: boolean;
	/** One file's diff, against the merge-base, uncommitted work included. */
	onPatch?: (path: string) => Promise<string | null>;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	const [open, setOpen] = useState<string | null>(null);
	if (live?.exists) {
		return (
			<LiveList
				live={live}
				following={following}
				open={open}
				onToggle={(path) => setOpen((current) => (current === path ? null : path))}
				onPatch={onPatch}
				onOpen={(path) => {
					const index = changes?.files.findIndex((file) => file.path === path) ?? -1;
					return onOpenFile && index >= 0 ? () => onOpenFile(index) : undefined;
				}}
			/>
		);
	}
	if (!changes) return null;
	return (
		<Section title={t("card.changes")}>
			{!changes.exists ? (
				<Text style={{ color: theme.textMuted }}>{t("card.noChanges")}</Text>
			) : (
				<>
					<Text style={{ color: theme.textMuted }}>
						{t(changes.commitCount === undefined ? "card.changesSummaryFiles" : "card.changesSummary", {
							files: changes.filesChanged ?? changes.files.length,
							additions: changes.additions ?? 0,
							deletions: changes.deletions ?? 0,
							commits: changes.commitCount ?? 0,
						})}
					</Text>
					{changes.files.slice(0, MAX_FILES).map((file, index) => (
						<FileRow
							key={file.path}
							file={file}
							open={open === file.path}
							onToggle={() => setOpen((current) => (current === file.path ? null : file.path))}
							onOpen={onOpenFile ? () => onOpenFile(index) : undefined}
						/>
					))}
				</>
			)}
		</Section>
	);
}

function LiveList({
	live,
	following,
	open,
	onToggle,
	onPatch,
	onOpen,
}: {
	live: LiveChanges;
	following: boolean;
	open: string | null;
	onToggle: (path: string) => void;
	onPatch?: (path: string) => Promise<string | null>;
	/** The full-screen diff of a file, when the card's changes list it. */
	onOpen: (path: string) => (() => void) | undefined;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	const hidden = live.files.length - MAX_FILES;
	return (
		<Section
			title={t("card.changes")}
			action={following ? <Chip label={t("card.liveChanges")} icon="radio" color={theme.success} /> : undefined}
		>
			<Text style={{ color: theme.textMuted }}>
				{t("card.changesSummaryFiles", {
					files: live.files.length,
					additions: live.additions,
					deletions: live.deletions,
				})}
			</Text>
			{live.failed ? <Text style={{ color: theme.danger }}>{t("card.liveUnreadable")}</Text> : null}
			{live.files.slice(0, MAX_FILES).map((file) => (
				<LiveRow
					key={file.path}
					file={file}
					latest={file.path === live.lastChangedPath}
					open={open === file.path}
					onToggle={() => onToggle(file.path)}
					onPatch={onPatch}
					onOpen={onOpen(file.path)}
				/>
			))}
			{hidden > 0 ? (
				<Text style={{ color: theme.textMuted }}>{t("card.moreFiles", { count: hidden })}</Text>
			) : null}
			{live.truncated ? <Text style={{ color: theme.textMuted }}>{t("card.liveTruncated")}</Text> : null}
		</Section>
	);
}

function LiveRow({
	file,
	latest,
	open,
	onToggle,
	onPatch,
	onOpen,
}: {
	file: LiveFile;
	latest: boolean;
	open: boolean;
	onToggle: () => void;
	onPatch?: (path: string) => Promise<string | null>;
	onOpen?: () => void;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	return (
		<View>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				accessibilityLabel={t("card.fileToggle", { path: file.path })}
				onPress={onToggle}
				style={[styles.file, latest ? { backgroundColor: theme.elevated, borderRadius: RADIUS.sm } : null]}
			>
				<Icon name={FILE_ICONS[file.status]} size={14} color={latest ? theme.accent : theme.textMuted} />
				<Text style={[mono.text, { color: theme.text, flex: 1 }]} numberOfLines={1} ellipsizeMode="head">
					{file.path}
				</Text>
				<Text style={{ color: theme.success }}>+{file.additions}</Text>
				<Text style={{ color: theme.danger }}>−{file.deletions}</Text>
			</Pressable>
			{file.uncommitted || latest ? (
				<View style={styles.marks}>
					{latest ? <Chip label={t("card.justChanged")} icon="zap" color={theme.accent} /> : null}
					{file.uncommitted ? <Chip label={t("card.writing")} icon="edit-3" /> : null}
				</View>
			) : null}
			{open ? (
				<>
					<LivePatch path={file.path} onPatch={onPatch} />
					{onOpen ? <Button label={t("cardFiles.open")} icon="maximize-2" variant="ghost" onPress={onOpen} /> : null}
				</>
			) : null}
		</View>
	);
}

/** A live file's diff, asked when it is opened. */
function LivePatch({ path, onPatch }: { path: string; onPatch?: (path: string) => Promise<string | null> }) {
	const { t } = useTranslation();
	const theme = useTheme();
	const [patch, setPatch] = useState<string | null | undefined>(onPatch ? undefined : null);
	useEffect(() => {
		if (!onPatch) return;
		let current = true;
		onPatch(path).then(
			(read) => current && setPatch(read),
			() => current && setPatch(null),
		);
		return () => {
			current = false;
		};
	}, [path, onPatch]);
	if (patch === undefined) return <Text style={{ color: theme.textMuted }}>{t("common.loading")}</Text>;
	return <Patch patch={patch} />;
}

function FileRow({
	file,
	open,
	onToggle,
	onOpen,
}: {
	file: ChangedFile;
	open: boolean;
	onToggle: () => void;
	onOpen?: () => void;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	return (
		<View>
			<Pressable
				accessibilityRole="button"
				accessibilityState={{ expanded: open }}
				accessibilityLabel={t("card.fileToggle", { path: file.path })}
				onPress={onToggle}
				style={styles.file}
			>
				<Icon name={FILE_ICONS[file.status]} size={14} color={theme.textMuted} />
				<Text style={[mono.text, { color: theme.text, flex: 1 }]} numberOfLines={1} ellipsizeMode="head">
					{file.path}
				</Text>
				<Text style={{ color: theme.success }}>+{file.additions}</Text>
				<Text style={{ color: theme.danger }}>−{file.deletions}</Text>
			</Pressable>
			{open ? (
				<>
					<Patch patch={file.patch} />
					{onOpen ? <Button label={t("cardFiles.open")} icon="maximize-2" variant="ghost" onPress={onOpen} /> : null}
				</>
			) : null}
		</View>
	);
}

function Patch({ patch }: { patch: string | null }) {
	const { t } = useTranslation();
	const theme = useTheme();
	if (!patch) return <Text style={{ color: theme.textMuted }}>{t("card.noPatch")}</Text>;
	const { lines, truncated } = patchLines(patch);
	return (
		<View style={[styles.patch, { borderColor: theme.border, backgroundColor: theme.surface }]}>
			<ScrollView horizontal>
				<View>
					{lines.map((line) => (
						<Text
							key={line.n}
							style={[mono.text, lineStyle(theme, line.kind)]}
							selectable
						>
							{line.text || " "}
						</Text>
					))}
				</View>
			</ScrollView>
			{truncated ? <Text style={{ color: theme.textMuted, padding: SPACE.sm }}>{t("card.patchTruncated")}</Text> : null}
		</View>
	);
}

export function lineStyle(theme: Theme, kind: PatchLineKind) {
	switch (kind) {
		case "added":
			return { color: theme.success };
		case "removed":
			return { color: theme.danger };
		case "hunk":
			return { color: theme.accent };
		case "meta":
			return { color: theme.textFaint };
		default:
			return { color: theme.text };
	}
}

const styles = StyleSheet.create({
	file: { flexDirection: "row", gap: SPACE.sm, alignItems: "center", paddingVertical: SPACE.xs, minHeight: 32 },
	marks: { flexDirection: "row", gap: SPACE.xs, paddingLeft: SPACE.lg, paddingBottom: SPACE.xs },
	patch: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.sm, padding: SPACE.sm, marginBottom: SPACE.sm },
});
