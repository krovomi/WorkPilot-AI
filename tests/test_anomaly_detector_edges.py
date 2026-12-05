"""The anomaly detector in the cases `test_anomaly_detector.py` does not play.

A read with no path, a configuration change, an alert listener that fails,
global statistics with anomalies, and ended sessions: counted once (they were
counted twice, once as active), looked up, refused new events, and averaged
once into the baseline.
"""

from __future__ import annotations

import pytest
from security.anomaly_detector import AnomalyDetector, AnomalyType, EventType


def test_a_read_with_no_path_is_not_an_anomaly() -> None:
    detector = AnomalyDetector()
    session = detector.start_session("t1")
    detector.record_event(session.session_id, EventType.FILE_READ.value, {})
    assert session.anomalies == []
    assert detector.get_trust_score(session.session_id) == 100.0


def test_a_config_change_alerts_even_when_a_listener_fails(caplog) -> None:
    detector = AnomalyDetector(thresholds={"trust_score_pause_threshold": 99.0})
    heard: list[str] = []

    def broken(alert) -> None:
        raise RuntimeError("listener down")

    detector.on_alert(broken)
    detector.on_alert(lambda alert: heard.append(alert.action_taken))
    session = detector.start_session("t1")

    detector.record_event(
        session.session_id, EventType.CONFIG_CHANGE.value, {"path": "settings.json"}
    )

    [anomaly] = session.anomalies
    assert anomaly.anomaly_type == AnomalyType.SYSTEM_CONFIG_MODIFICATION.value
    assert anomaly.evidence == {"path": "settings.json"}
    assert heard == ["paused"]
    assert [a.action_taken for a in detector.get_alerts()] == ["paused"]
    assert "Alert listener error: listener down" in caplog.text

    stats = detector.get_stats()
    assert stats["anomaly_type_counts"] == {
        AnomalyType.SYSTEM_CONFIG_MODIFICATION.value: 1
    }
    assert stats["paused_sessions"] == 1


def test_an_ended_session_is_counted_once_and_averaged_once() -> None:
    detector = AnomalyDetector()
    first = detector.start_session("t1", agent_type="qa")
    detector.record_event(first.session_id, EventType.COMMAND_EXEC.value, {})
    detector.end_session(first.session_id)
    second = detector.start_session("t2", agent_type="qa")
    for _ in range(3):
        detector.record_event(second.session_id, EventType.COMMAND_EXEC.value, {})
    detector.end_session(second.session_id)
    detector.end_session(second.session_id)  # a second end changes nothing

    assert detector.get_session(first.session_id) is first
    assert [s.task_id for s in detector.list_sessions()] == ["t1", "t2"]
    assert [s.task_id for s in detector.list_sessions(status="completed")] == [
        "t1",
        "t2",
    ]
    stats = detector.get_stats()
    assert (stats["total_sessions"], stats["total_events"]) == (2, 4)
    baseline = detector.get_baseline("qa")
    assert baseline.sample_count == 2
    assert baseline.avg_commands_executed == 2.0
    with pytest.raises(ValueError, match="status 'completed'"):
        detector.record_event(first.session_id, EventType.COMMAND_EXEC.value, {})
    with pytest.raises(KeyError, match="not found"):
        detector.get_session("nobody")
