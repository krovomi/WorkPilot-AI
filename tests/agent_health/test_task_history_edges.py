"""Task logs read for agent health, where their fields are not what they should be."""

from __future__ import annotations

from agent_health.task_history import phase_runs


def test_logs_without_phases_have_no_run():
    assert phase_runs({"phases": ["planning"]}) == []
    assert phase_runs({}) == []


def test_unreadable_times_and_entries_leave_the_run_without_them():
    [run] = phase_runs(
        {
            "phases": {
                "planning": {
                    "status": "completed",
                    "started_at": 1700000000,
                    "completed_at": "yesterday",
                    "entries": [
                        "a line",
                        {"type": "text", "provider": "openai", "model": "gpt-6.1"},
                    ],
                }
            }
        }
    )

    assert run.run.duration_s == 0.0 and run.run.timestamp == 0.0
    assert (run.key.provider, run.key.model) == ("openai", "gpt-6.1")
