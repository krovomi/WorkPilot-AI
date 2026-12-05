/**
 * The project's Jira on the phone: its issues, read with the person's own
 * Jira token, imported as cards of the board. The server keeps where the
 * project's Jira is (an administrator sets it here or on the desktop) and
 * the person's token; the phone never reads a token back. An issue the
 * board already has opens its card instead of being imported again.
 */

import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { ApiError } from "../../../../api/client";
import { useApi, useSession } from "../../../../auth/session";
import { useLoad } from "../../../../hooks/useLoad";
import { describeError } from "../../../../i18n";
import {
	filterIssues,
	importSummary,
	JIRA_DEPLOYMENTS,
	type JiraConfig,
	type JiraDeployment,
	type JiraImportResult,
	type JiraIssue,
	type JiraSearch,
	MAX_IMPORT,
	NO_SEARCH,
	plannedSprint,
} from "../../../../jira/types";
import { Button, ErrorBanner, Field, Loading, Section } from "../../../../ui/components";
import { Icon } from "../../../../ui/Icon";
import { RADIUS, SPACE, TYPE, useTheme } from "../../../../ui/theme";

export default function Jira() {
	const { projectId } = useLocalSearchParams<{ projectId: string }>();
	const { t } = useTranslation();
	const theme = useTheme();
	const api = useApi();
	const { can } = useSession();
	const [editing, setEditing] = useState(false);
	const loadConfig = useCallback(() => api.jiraConfig(projectId), [api, projectId]);
	const config = useLoad(loadConfig);

	if (config.loading && !config.data) return <Loading />;
	const current = config.data;
	const mayConfigure = can("integration.write");
	return (
		<ScrollView
			contentContainerStyle={styles.content}
			keyboardShouldPersistTaps="handled"
			refreshControl={
				<RefreshControl refreshing={config.refreshing} onRefresh={config.reload} tintColor={theme.accent} />
			}
		>
			<ErrorBanner error={config.error} />
			{current && (!current.configured || editing) ? (
				mayConfigure ? (
					<ConfigForm
						projectId={projectId}
						config={current}
						onDone={async () => {
							setEditing(false);
							await config.reload();
						}}
						onCancel={current.configured ? () => setEditing(false) : undefined}
					/>
				) : (
					<Text style={{ color: theme.textMuted, lineHeight: 21 }}>{t("jira.notConfigured")}</Text>
				)
			) : null}
			{current?.configured && !editing ? (
				<>
					<View style={[styles.card, { borderColor: theme.border, backgroundColor: theme.surface }]}>
						<Text style={[TYPE.label, { color: theme.textMuted }]}>{t(`jira.deployments.${current.deployment ?? "auto"}`)}</Text>
						<Text style={{ color: theme.text, fontWeight: "600" }}>{current.siteUrl}</Text>
						{current.projectKey ? (
							<Text style={{ color: theme.textMuted }}>{t("jira.projectKeyLine", { key: current.projectKey })}</Text>
						) : null}
						{mayConfigure ? (
							<Button label={t("jira.edit")} variant="secondary" icon="settings" onPress={() => setEditing(true)} />
						) : null}
					</View>
					{current.siteAllowed === false ? (
						<ErrorBanner message={t("errors.codes.JIRA_HOST_NOT_ALLOWED")} />
					) : (
						<Issues projectId={projectId} />
					)}
				</>
			) : null}
		</ScrollView>
	);
}

function ConfigForm({
	projectId,
	config,
	onDone,
	onCancel,
}: {
	projectId: string;
	config: JiraConfig;
	onDone: () => Promise<void>;
	onCancel?: () => void;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	const api = useApi();
	const [siteUrl, setSiteUrl] = useState(config.siteUrl ?? "");
	const [deployment, setDeployment] = useState<JiraDeployment>(config.deployment ?? "auto");
	const [projectKey, setProjectKey] = useState(config.projectKey ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);

	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			await api.saveJiraConfig(projectId, {
				siteUrl: siteUrl.trim(),
				deployment,
				projectKey: projectKey.trim() || null,
				// What the desktop sets about the write-back is kept as it is.
				prComment: config.prComment ?? true,
				statusOnPr: config.statusOnPr ?? null,
				statusOnMerge: config.statusOnMerge ?? null,
			});
			await onDone();
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Section title={t("jira.configTitle")}>
			<Text style={{ color: theme.textMuted, lineHeight: 21 }}>{t("jira.configIntro")}</Text>
			<ErrorBanner error={error} />
			<Field
				label={t("jira.siteUrl")}
				value={siteUrl}
				onChangeText={setSiteUrl}
				placeholder="https://your-team.atlassian.net"
				autoCapitalize="none"
				autoCorrect={false}
				keyboardType="url"
				maxLength={2000}
			/>
			<Text style={[TYPE.label, { color: theme.textMuted }]}>{t("jira.deployment")}</Text>
			<View accessibilityRole="radiogroup" style={styles.choices}>
				{JIRA_DEPLOYMENTS.map((value) => {
					const selected = value === deployment;
					return (
						<Pressable
							key={value}
							accessibilityRole="radio"
							accessibilityLabel={t(`jira.deployments.${value}`)}
							accessibilityState={{ checked: selected }}
							aria-checked={selected}
							onPress={() => setDeployment(value)}
							style={[styles.choice, { borderColor: selected ? theme.accent : theme.border }]}
						>
							<Text style={{ color: theme.text }}>
								{selected ? "✓ " : ""}
								{t(`jira.deployments.${value}`)}
							</Text>
						</Pressable>
					);
				})}
			</View>
			<Field
				label={t("jira.projectKey")}
				value={projectKey}
				onChangeText={setProjectKey}
				placeholder="SHOP"
				autoCapitalize="characters"
				autoCorrect={false}
				maxLength={255}
			/>
			<View style={styles.line}>
				{onCancel ? (
					<View style={{ flex: 1 }}>
						<Button label={t("common.cancel")} variant="secondary" onPress={onCancel} />
					</View>
				) : null}
				<View style={{ flex: 1 }}>
					<Button label={t("jira.save")} busy={busy} disabled={!siteUrl.trim()} onPress={() => void save()} />
				</View>
			</View>
		</Section>
	);
}

function Issues({ projectId }: { projectId: string }) {
	const { t } = useTranslation();
	const theme = useTheme();
	const api = useApi();
	const router = useRouter();
	const { can } = useSession();
	// What Jira was asked: the words sent and the filters; the typed words
	// narrow the loaded issues at once, and are sent when searched.
	const [search, setSearch] = useState<JiraSearch>(NO_SEARCH);
	const load = useCallback(() => api.jiraIssues(projectId, search), [api, projectId, search]);
	const issues = useLoad(load);
	// The pages loaded after the first, for this search.
	const [more, setMore] = useState<{ search: JiraSearch; items: JiraIssue[]; next: string | null } | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [query, setQuery] = useState("");
	const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const [results, setResults] = useState<JiraImportResult[] | null>(null);
	const extra = more?.search === search ? more : null;
	const next = extra ? extra.next : (issues.data?.next ?? null);
	const loaded = useMemo(() => [...(issues.data?.items ?? []), ...(extra?.items ?? [])], [issues.data, extra]);
	const shown = useMemo(
		() => (query.trim() === search.text ? loaded : filterIssues(loaded, query)),
		[loaded, query, search.text],
	);
	const mayImport = can("task.write");

	if (issues.loading && !issues.data) return <Loading />;
	if (issues.error instanceof ApiError && issues.error.code === "JIRA_TOKEN_MISSING") {
		return <TokenForm onSaved={issues.reload} />;
	}

	const searching = search.text !== "" || search.mine || search.currentSprint || search.openOnly;
	const ask = (change: Partial<JiraSearch>) => setSearch((current) => ({ ...current, ...change }));

	const loadMore = async (cursor: string) => {
		setLoadingMore(true);
		setError(null);
		try {
			const page = await api.jiraIssues(projectId, search, cursor);
			setMore({ search, items: [...(extra?.items ?? []), ...page.items], next: page.next });
		} catch (err) {
			setError(err);
		} finally {
			setLoadingMore(false);
		}
	};

	const toggle = (key: string) =>
		setChosen((current) => {
			const next = new Set(current);
			if (next.has(key)) next.delete(key);
			else if (next.size < MAX_IMPORT) next.add(key);
			return next;
		});

	const importChosen = async () => {
		setBusy(true);
		setError(null);
		try {
			setResults(await api.importJiraIssues(projectId, [...chosen]));
			setChosen(new Set());
			await issues.reload();
		} catch (err) {
			setError(err);
		} finally {
			setBusy(false);
		}
	};

	const summary = results ? importSummary(results) : null;
	const openCard = (cardId: string) =>
		router.push({ pathname: "/projects/[projectId]/cards/[cardId]", params: { projectId, cardId } });

	return (
		<Section title={t("jira.issuesTitle")}>
			<ErrorBanner error={issues.error ?? error} />
			{summary ? (
				<Text accessibilityRole="summary" style={{ color: theme.textMuted }}>
					{t("jira.imported", { count: summary.created })}
					{summary.existing ? ` ${t("jira.alreadyThere", { count: summary.existing })}` : ""}
					{summary.failed ? ` ${t("jira.failed", { count: summary.failed })}` : ""}
				</Text>
			) : null}
			<Field
				label={t("jira.search")}
				value={query}
				onChangeText={setQuery}
				autoCapitalize="none"
				autoCorrect={false}
				placeholder={t("jira.searchPlaceholder")}
				returnKeyType="search"
				onSubmitEditing={() => ask({ text: query.trim() })}
			/>
			{query.trim() !== search.text ? (
				<Button
					label={t("jira.searchJira")}
					icon="search"
					variant="secondary"
					onPress={() => ask({ text: query.trim() })}
				/>
			) : null}
			<Filter label={t("jira.mine")} value={search.mine} onChange={(mine) => ask({ mine })} />
			<Filter
				label={t("jira.currentSprint")}
				value={search.currentSprint}
				onChange={(currentSprint) => ask({ currentSprint })}
			/>
			<Filter label={t("jira.openOnly")} value={search.openOnly} onChange={(openOnly) => ask({ openOnly })} />
			{issues.data && shown.length === 0 ? (
				<Text style={{ color: theme.textMuted }}>
					{t(query || searching ? "jira.noMatch" : "jira.empty")}
				</Text>
			) : null}
			{shown.map((issue) => (
				<IssueRow
					key={issue.id}
					issue={issue}
					selectable={mayImport}
					selected={chosen.has(issue.id)}
					onToggle={() => toggle(issue.id)}
					onOpenCard={openCard}
				/>
			))}
			{next ? (
				<Button
					label={t("jira.more")}
					icon="chevron-down"
					variant="secondary"
					busy={loadingMore}
					onPress={() => void loadMore(next)}
				/>
			) : null}
			{mayImport ? (
				<Button
					label={t("jira.import", { count: chosen.size })}
					icon="download"
					busy={busy}
					disabled={chosen.size === 0}
					onPress={() => void importChosen()}
				/>
			) : (
				<Text style={{ color: theme.textFaint }}>{t("jira.readOnly")}</Text>
			)}
		</Section>
	);
}

function IssueRow({
	issue,
	selectable,
	selected,
	onToggle,
	onOpenCard,
}: {
	issue: JiraIssue;
	selectable: boolean;
	selected: boolean;
	onToggle: () => void;
	onOpenCard: (cardId: string) => void;
}) {
	const { t } = useTranslation();
	const theme = useTheme();
	const sprint = plannedSprint(issue);
	const details = [issue.workItemType, issue.state, issue.priority].filter(Boolean).join(" · ");
	const work = [
		issue.epic?.key,
		sprint?.name,
		typeof issue.storyPoints === "number" ? t("jira.points", { count: issue.storyPoints }) : null,
	]
		.filter(Boolean)
		.join(" · ");
	const body = (
		<>
			<View style={styles.line}>
				<Text style={[TYPE.label, { color: theme.accent }]}>{issue.id}</Text>
				{issue.cardId ? (
					<Text style={[TYPE.label, { color: theme.success }]}>{t("jira.onBoard")}</Text>
				) : null}
			</View>
			<Text style={{ color: theme.text, fontWeight: "600" }}>{issue.title}</Text>
			{details ? <Text style={{ color: theme.textMuted, fontSize: 12 }}>{details}</Text> : null}
			{work ? <Text style={{ color: theme.textMuted, fontSize: 12 }}>{work}</Text> : null}
			{issue.assignedTo ? <Text style={{ color: theme.textFaint, fontSize: 12 }}>{issue.assignedTo}</Text> : null}
		</>
	);
	const style = [styles.issue, { borderColor: selected ? theme.accent : theme.border, backgroundColor: theme.surface }];
	if (issue.cardId) {
		const cardId = issue.cardId;
		return (
			<Pressable
				accessibilityRole="button"
				accessibilityLabel={t("jira.openCard", { key: issue.id })}
				onPress={() => onOpenCard(cardId)}
				style={style}
			>
				{body}
			</Pressable>
		);
	}
	if (!selectable) return <View style={style}>{body}</View>;
	return (
		<Pressable
			accessibilityRole="checkbox"
			accessibilityLabel={`${issue.id} ${issue.title}`}
			accessibilityState={{ checked: selected }}
			aria-checked={selected}
			onPress={onToggle}
			style={style}
		>
			<View style={styles.check}>
				<Icon name={selected ? "check-square" : "square"} size={18} color={selected ? theme.accent : theme.textFaint} />
				<View style={{ flex: 1, gap: 2 }}>{body}</View>
			</View>
		</Pressable>
	);
}

/** One of the search's filters: a labelled switch. */
function Filter({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
	const theme = useTheme();
	return (
		<View style={styles.filter}>
			<Text style={{ color: theme.text, flex: 1 }}>{label}</Text>
			<Switch
				accessibilityLabel={label}
				value={value}
				onValueChange={onChange}
				trackColor={{ true: theme.accent, false: theme.elevated }}
			/>
		</View>
	);
}

/** The person's Jira token, and the Atlassian e-mail when it is not their sign-in address. */
function TokenForm({ onSaved }: { onSaved: () => Promise<void> }) {
	const { t } = useTranslation();
	const theme = useTheme();
	const api = useApi();
	const [email, setEmail] = useState("");
	const [token, setToken] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			if (email.trim()) await api.setSecret("jira_email", email.trim());
			await api.setSecret("jira_token", token.trim());
			setToken("");
			await onSaved();
		} catch (err) {
			setError(describeError(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Section title={t("jira.tokenTitle")}>
			<Text style={{ color: theme.textMuted, lineHeight: 21 }}>{t("jira.tokenIntro")}</Text>
			<ErrorBanner message={error} />
			<Field
				label={t("jira.email")}
				value={email}
				onChangeText={setEmail}
				autoCapitalize="none"
				autoCorrect={false}
				keyboardType="email-address"
				maxLength={320}
			/>
			<Field
				label={t("jira.token")}
				value={token}
				onChangeText={setToken}
				secureTextEntry
				autoCapitalize="none"
				autoCorrect={false}
				maxLength={4096}
			/>
			<Button label={t("jira.saveToken")} busy={busy} disabled={!token.trim()} onPress={() => void save()} />
		</Section>
	);
}

const styles = StyleSheet.create({
	content: { padding: SPACE.lg, gap: SPACE.lg, paddingBottom: SPACE.xl * 2 },
	card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md, gap: SPACE.xs },
	issue: { borderWidth: StyleSheet.hairlineWidth, borderRadius: RADIUS.md, padding: SPACE.md, gap: 2 },
	check: { flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm },
	line: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	choices: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
	filter: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
	choice: { borderWidth: 1, borderRadius: RADIUS.md, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm },
});
