/**
 * The « Règle des temps » on the phone: the agents (violet), mix (teal) and
 * manual (amber) ranges as three lanes on one log scale (5 min → 3 weeks),
 * the agents' real time as a tick once the card is finished. Colour is never
 * the only sign: the screen reader gets the sentence, `full` writes the ticks.
 */

import { useTranslation } from "react-i18next";
import { StyleSheet, Text, View } from "react-native";
import { TYPE, useTheme } from "../ui/theme";
import { formatTimeRange, formatWorkDuration, rulePosition, SCENARIO_COLOR } from "./format";
import { TIME_SCENARIOS, type TaskTimeEstimate } from "./types";

const TICKS = [
	{ minutes: 15, key: "tick15m" },
	{ minutes: 60, key: "tick1h" },
	{ minutes: 7 * 60, key: "tick1d" },
	{ minutes: 5 * 7 * 60, key: "tick1w" },
] as const;

export function ruleSentence(
	estimate: TaskTimeEstimate,
	hoursPerDay: number,
	actual: number | null | undefined,
	t: ReturnType<typeof useTranslation>["t"],
	language: string,
): string {
	const range = (s: (typeof TIME_SCENARIOS)[number]) => formatTimeRange(estimate[s].range, hoursPerDay, t, language);
	const sentence = t("timeRanges.ruleLabel", { agents: range("agents"), mix: range("mix"), manual: range("manual") });
	if (actual == null) return sentence;
	return `${sentence} ${t("timeRanges.actualLabel", { actual: formatWorkDuration(actual, hoursPerDay, t, language) })}`;
}

export function TimeRule({
	estimate,
	hoursPerDay,
	actualMinutes,
	full = false,
}: {
	estimate: TaskTimeEstimate;
	hoursPerDay: number;
	actualMinutes?: number | null;
	full?: boolean;
}) {
	const { t, i18n } = useTranslation();
	const theme = useTheme();
	const lane = full ? 6 : 3;
	const actual = actualMinutes != null && actualMinutes > 0 ? rulePosition(actualMinutes) : null;
	return (
		<View
			accessible
			accessibilityRole="image"
			accessibilityLabel={ruleSentence(estimate, hoursPerDay, actualMinutes, t, i18n.language)}
			testID="time-rule"
		>
			<View style={[styles.lanes, { gap: full ? 3 : 2 }]}>
				{TIME_SCENARIOS.map((scenario) => {
					const { range, reliability } = estimate[scenario];
					const left = rulePosition(range.low);
					const width = Math.max(2, rulePosition(range.high) - left);
					return (
						<View key={scenario} style={[styles.track, { height: lane, backgroundColor: theme.elevated }]}>
							<View
								style={{
									position: "absolute",
									left: `${left}%`,
									width: `${width}%`,
									height: lane,
									borderRadius: lane / 2,
									backgroundColor: SCENARIO_COLOR[scenario],
									opacity: reliability === "low" ? 0.6 : 1,
								}}
							/>
						</View>
					);
				})}
				{actual !== null ? (
					<View testID="time-rule-actual" style={[styles.actual, { left: `${actual}%`, backgroundColor: theme.text }]} />
				) : null}
			</View>
			{full ? (
				<View style={styles.ticks}>
					{TICKS.map((tick) => (
						<Text
							key={tick.key}
							style={[TYPE.caption, styles.tick, { left: `${rulePosition(tick.minutes)}%`, color: theme.textFaint }]}
						>
							{t(`timeRanges.${tick.key}`)}
						</Text>
					))}
				</View>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	lanes: { position: "relative" },
	track: { borderRadius: 3, overflow: "hidden" },
	actual: { position: "absolute", top: -2, bottom: -2, width: 2, marginLeft: -1, borderRadius: 1 },
	ticks: { height: 16, marginTop: 4, position: "relative" },
	tick: { position: "absolute", transform: [{ translateX: -12 }] },
});
