/**
 * The card's tickets (« Tickets liés »), as on the desktop's task detail:
 * each linked ticket with its key, title and status, opened in the browser;
 * link the card to a ticket of the project's tracker (read first, so the
 * person sees which ticket it is), change it, or unlink it. Linking writes,
 * when the box is on, one comment on the ticket naming the task, with the
 * person's own token (`shared_features/tracker_links.py`). Changing needs
 * `task.write`; the server checks it again, and the tracker's own right.
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Linking, StyleSheet, Switch, Text, View } from "react-native";
import { useApi } from "../auth/session";
import { describeError } from "../i18n";
import { ChoiceChips } from "../new-card/ChoiceChips";
import {
	type CardTrackerLink,
	type CardTrackerLinks,
	commentLanguage,
	type TrackerKind,
	type TrackerLookup,
} from "../tracker-links/types";
import { Button, ErrorBanner, Field, Section } from "../ui/components";
import { Chip } from "../ui/kit";
import { SPACE, TYPE, useTheme } from "../ui/theme";

/** A comment failure, by its code when the app knows it. */
function commentFailure(t: ReturnType<typeof useTranslation>["t"], exists: (key: string) => boolean, code: string) {
	const reason = exists(`errors.codes.${code}`) ? t(`errors.codes.${code}`) : code;
	return t("trackerLinks.commentFailed", { reason });
}

export function TrackerLinksSection({
	projectId,
	cardId,
	canWrite,
}: {
	projectId: string;
	cardId: string;
	canWrite: boolean;
}) {
	const { t, i18n } = useTranslation();
	const theme = useTheme();
	const api = useApi();
	const [state, setState] = useState<CardTrackerLinks | null>(null);
	const [linking, setLinking] = useState(false);
	const [tracker, setTracker] = useState<TrackerKind | null>(null);
	const [key, setKey] = useState("");
	const [found, setFound] = useState<TrackerLookup | null>(null);
	const [comment, setComment] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [warning, setWarning] = useState<string | null>(null);

	const load = useCallback(async () => {
		try {
			setState(await api.trackerLinks(projectId, cardId));
		} catch {
			// The section stays as it was; the card's own errors are shown above.
		}
	}, [api, projectId, cardId]);

	useEffect(() => {
		void load();
	}, [load]);

	if (!state) return null;
	const trackers = canWrite ? state.trackers : [];
	if (state.links.length === 0 && trackers.length === 0) return null;
	const chosen = tracker ?? trackers[0];
	const current = state.links.find((link) => link.tracker === chosen);

	const reset = () => {
		setLinking(false);
		setKey("");
		setFound(null);
		setComment(true);
		setError(null);
	};

	const act = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (err) {
			setError(describeError(err));
		} finally {
			setBusy(false);
		}
	};

	const read = () =>
		act(async () => {
			setFound(await api.lookupTicket(projectId, chosen, key.trim()));
		});

	const link = (ticket: TrackerLookup["ticket"]) =>
		act(async () => {
			const result = await api.linkTicket(
				projectId,
				cardId,
				ticket.tracker,
				ticket.key,
				comment,
				commentLanguage(i18n.language),
			);
			setState({ ...state, links: result.links });
			setWarning(result.commentError ? commentFailure(t, i18n.exists, result.commentError) : null);
			reset();
		});

	const unlink = (target: CardTrackerLink) => {
		const body = target.commented ? t("trackerLinks.unlinkBodyComment") : t("trackerLinks.unlinkBody");
		Alert.alert(t("trackerLinks.unlinkTitle", { key: target.label }), body, [
			{ text: t("common.cancel"), style: "cancel" },
			{
				text: t("trackerLinks.unlink"),
				style: "destructive",
				onPress: () =>
					void act(async () => {
						const result = await api.unlinkTicket(projectId, cardId, target.tracker);
						setState({ ...state, links: result.links });
						setWarning(result.commentError ? commentFailure(t, i18n.exists, result.commentError) : null);
					}),
			},
		]);
	};

	const otherCard = found?.cardId && found.cardId !== cardId ? found.cardId : null;

	return (
		<Section title={t("trackerLinks.title")} icon="link">
			{state.links.length === 0 ? (
				<Text style={{ color: theme.textMuted }}>{t("trackerLinks.none")}</Text>
			) : null}
			{state.links.map((item) => (
				<View key={item.tracker} style={[styles.link, { borderColor: theme.border }]}>
					<View style={styles.row}>
						<Text style={[TYPE.body, { color: theme.text, fontWeight: "700" }]}>
							{t(`trackerLinks.trackers.${item.tracker}`)} {item.label}
						</Text>
						{item.state ? <Chip label={item.state} /> : null}
						{item.linkedByHand ? null : <Chip label={t("trackerLinks.imported")} />}
					</View>
					{item.title ? <Text style={{ color: theme.text }}>{item.title}</Text> : null}
					<View style={styles.row}>
						{item.url ? (
							<Button
								label={t("trackerLinks.open", { key: item.label })}
								icon="external-link"
								variant="secondary"
								onPress={() => void Linking.openURL(item.url as string)}
							/>
						) : null}
						{canWrite ? (
							<Button
								label={t("trackerLinks.unlink")}
								icon="x"
								variant="danger"
								disabled={busy}
								onPress={() => unlink(item)}
							/>
						) : null}
					</View>
				</View>
			))}
			{warning ? <Text style={{ color: theme.warning }}>{warning}</Text> : null}
			{trackers.length > 0 && !linking ? (
				<Button label={t("trackerLinks.link")} icon="link" variant="secondary" onPress={() => setLinking(true)} />
			) : null}
			{linking ? (
				<View style={{ gap: SPACE.sm }}>
					{trackers.length > 1 ? (
						<ChoiceChips
							label={t("trackerLinks.tracker")}
							choices={trackers.map((value) => ({ value, label: t(`trackerLinks.trackers.${value}`) }))}
							selected={chosen}
							onSelect={(value) => {
								setTracker(value);
								setFound(null);
							}}
						/>
					) : null}
					<Field
						label={t("trackerLinks.key")}
						placeholder={t(chosen === "jira" ? "trackerLinks.keyPlaceholder" : "trackerLinks.numberPlaceholder")}
						value={key}
						onChangeText={(value) => {
							setKey(value);
							setFound(null);
						}}
						autoCapitalize="characters"
						autoCorrect={false}
						maxLength={2048}
					/>
					{current ? (
						<Text style={{ color: theme.textMuted }}>
							{t("trackerLinks.replaces", { key: current.label })}
						</Text>
					) : null}
					{found ? (
						<View style={[styles.link, { borderColor: theme.border }]}>
							<View style={styles.row}>
								<Text style={[TYPE.body, { color: theme.text, fontWeight: "700" }]}>{found.ticket.label}</Text>
								{found.ticket.state ? <Chip label={found.ticket.state} /> : null}
							</View>
							<Text style={{ color: theme.text }}>{found.ticket.title}</Text>
							{otherCard ? (
								<Text style={{ color: theme.warning }}>{t("trackerLinks.onOtherCard", { card: otherCard })}</Text>
							) : null}
							<View style={styles.row}>
								<Text style={[TYPE.small, { color: theme.text, flex: 1 }]}>{t("trackerLinks.comment")}</Text>
								<Switch accessibilityLabel={t("trackerLinks.comment")} value={comment} onValueChange={setComment} />
							</View>
							<Text style={[TYPE.small, { color: theme.textMuted }]}>{t("trackerLinks.commentHint")}</Text>
						</View>
					) : null}
					{error ? <ErrorBanner message={error} /> : null}
					<View style={styles.row}>
						<Button label={t("common.cancel")} variant="secondary" onPress={reset} style={{ flex: 1 }} />
						{found ? (
							<Button
								label={t("trackerLinks.confirm", { key: found.ticket.label })}
								busy={busy}
								disabled={busy}
								onPress={() => void link(found.ticket)}
								style={{ flex: 1 }}
							/>
						) : (
							<Button
								label={t("trackerLinks.read")}
								busy={busy}
								disabled={busy || !key.trim()}
								onPress={() => void read()}
								style={{ flex: 1 }}
							/>
						)}
					</View>
				</View>
			) : error ? (
				<ErrorBanner message={error} />
			) : null}
		</Section>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, flexWrap: "wrap" },
	link: { gap: SPACE.xs, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: SPACE.sm },
});
