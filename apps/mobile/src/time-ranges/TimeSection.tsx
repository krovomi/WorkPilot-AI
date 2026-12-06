/**
 * A card's « Temps estimé » on the phone: the ruler, then each scenario's
 * range with its source and reliability, and what the agents save. A finished
 * card adds the agents' real time. Hidden when the card has no points or the
 * server does not serve the ranges.
 */

import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { Section } from "../ui/components";
import { SPACE, TYPE, useTheme } from "../ui/theme";
import { formatTimeRange, formatWorkDuration, SCENARIO_COLOR, timeGain } from "./format";
import { TimeRule } from "./TimeRule";
import { TIME_SCENARIOS, type CardTime, type ScenarioTime } from "./types";

export function TimeSection({ time, hoursPerDay }: { time: CardTime | undefined; hoursPerDay: number }) {
	const { t, i18n } = useTranslation();
	const theme = useTheme();
	const estimate = time?.estimate;
	if (!estimate) return null;
	const actual = time?.actualMinutes ?? null;
	const duration = (minutes: number) => formatWorkDuration(minutes, hoursPerDay, t, i18n.language);
	const basis = (scenario: ScenarioTime) => {
		const source = t(`timeRanges.source.${scenario.source}`);
		const withSamples = scenario.samples > 0 ? t("timeRanges.withSamples", { source, count: scenario.samples }) : source;
		return t("timeRanges.basis", { source: withSamples, reliability: t(`timeRanges.reliability.${scenario.reliability}`) });
	};
	const gain = timeGain(estimate, actual);
	return (
		<Section title={t(actual != null ? "timeRanges.titleDone" : "timeRanges.title")} icon="clock">
			<Text style={[TYPE.caption, { color: theme.textMuted }]}>{t("timeRanges.points", { count: estimate.points })}</Text>
			<TimeRule estimate={estimate} hoursPerDay={hoursPerDay} actualMinutes={actual} full />
			{TIME_SCENARIOS.map((scenario) => (
				<View key={scenario} style={styles.row}>
					<View style={[styles.swatch, { backgroundColor: SCENARIO_COLOR[scenario] }]} />
					<View style={{ flex: 1, gap: 2 }}>
						<View style={styles.head}>
							<Text style={[TYPE.body, { color: theme.text, fontWeight: "600", flex: 1 }]}>
								{t(`timeRanges.scenario.${scenario}`)}
							</Text>
							<Text style={[TYPE.body, { color: theme.text, fontWeight: "600" }]}>
								{formatTimeRange(estimate[scenario].range, hoursPerDay, t, i18n.language)}
							</Text>
						</View>
						<Text style={[TYPE.caption, { color: theme.textMuted }]}>
							{scenario === "agents"
								? t("timeRanges.withReview", {
										basis: basis(estimate.agents),
										review: formatTimeRange(estimate.agents.review, hoursPerDay, t, i18n.language),
									})
								: basis(estimate[scenario])}
						</Text>
					</View>
				</View>
			))}
			{actual != null ? (
				<Text style={{ color: theme.text }}>{t("timeRanges.actualLabel", { actual: duration(actual) })}</Text>
			) : null}
			{gain > 0 ? (
				<Text style={{ color: theme.success, fontWeight: "600" }}>
					{t(actual != null ? "timeRanges.gainDone" : "timeRanges.gainExpected", { gain: duration(gain) })}
				</Text>
			) : null}
			<Text style={[TYPE.caption, { color: theme.textFaint }]}>{t("timeRanges.privacy")}</Text>
		</Section>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: "row", gap: SPACE.sm, alignItems: "flex-start" },
	head: { flexDirection: "row", alignItems: "baseline", gap: SPACE.sm },
	swatch: { width: 10, height: 10, borderRadius: 5, marginTop: 6 },
});
