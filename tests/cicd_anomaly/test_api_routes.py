"""The CI/CD Anomaly Detective's routes, and a line two patterns of one kind match."""

from __future__ import annotations

from cicd_anomaly import AnomalyDetective, AnomalyKind
from cicd_anomaly import api as api_module
from fastapi import FastAPI
from fastapi.testclient import TestClient


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(api_module.router)
    return TestClient(app)


def test_a_line_two_timeout_patterns_match_is_one_signal_of_the_first():
    (signal,) = AnomalyDetective().scan("job build timed out after 30 minutes")
    assert signal.kind == AnomalyKind.TIMEOUT and signal.fix_id == "job_timeout"


def test_a_scanned_log_lists_its_signals():
    body = (
        _client()
        .post(
            "/api/cicd-anomaly/scan",
            json={"log": "Killed: out of memory", "label": "b-1"},
        )
        .json()
    )
    assert body["success"] is True and body["signal_count"] == len(body["signals"]) >= 1


def test_logs_are_analysed_together():
    samples = [{"label": f"b-{n}", "text": "npm ERR! ETIMEDOUT"} for n in range(2)]
    body = _client().post("/api/cicd-anomaly/analyse", json={"samples": samples}).json()
    assert body["success"] is True and "report" in body


def test_a_failing_detective_answers_a_safe_error(monkeypatch):
    class Broken:
        def scan(self, *args, **kwargs):
            raise RuntimeError("secret detail")

        analyse = scan

    monkeypatch.setattr(api_module, "AnomalyDetective", Broken)
    client = _client()
    for path, payload in (("/scan", {"log": "x"}), ("/analyse", {"samples": []})):
        body = client.post(f"/api/cicd-anomaly{path}", json=payload).json()
        assert body["success"] is False and "secret detail" not in body["error"]
