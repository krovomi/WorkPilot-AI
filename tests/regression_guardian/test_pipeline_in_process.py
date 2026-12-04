"""Regression Guardian in process: every monitoring source's payload, the
pipeline from webhook to test and fixtures (duplicates, failures, PII), the
framework detection and the Sentry feed's odd answers."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest
from regression_guardian import (
    DedupChecker,
    FixtureBuilder,
    Incident,
    IncidentParser,
    IncidentSeverity,
    IncidentSource,
    PipelineStatus,
    StackFrame,
    TestFramework,
    TestGenerator,
    WebhookHandler,
    stacks,
)
from regression_guardian.feed import SentryTarget, _breadcrumbs, sentry_events

PARSER = IncidentParser()


@pytest.mark.parametrize(
    ("payload", "source", "severity", "title"),
    [
        (
            {
                "alert_type": "error",
                "id": 7,
                "title": "High latency",
                "priority": "high",
                "tags": ["env:prod", "bare"],
            },
            IncidentSource.DATADOG,
            IncidentSeverity.ERROR,
            "High latency",
        ),
        (
            {
                "incident": {
                    "id": "PD1",
                    "title": "Checkout down",
                    "urgency": "high",
                    "service": {"name": "checkout"},
                }
            },
            IncidentSource.PAGERDUTY,
            IncidentSeverity.CRITICAL,
            "Checkout down",
        ),
        (
            {"condition_name": "Error rate", "targets": [{"name": "api"}]},
            IncidentSource.NEW_RELIC,
            IncidentSeverity.ERROR,
            "Error rate",
        ),
        (
            {"AlarmName": "cpu", "NewStateValue": "OK"},
            IncidentSource.CLOUDWATCH,
            IncidentSeverity.WARNING,
            "cpu",
        ),
        (
            {"alerts": [{"fingerprint": "f1", "labels": {"alertname": "Disk full"}}]},
            IncidentSource.GRAFANA,
            IncidentSeverity.ERROR,
            "Disk full",
        ),
        (
            {"alert": {"alertId": "og1", "message": "Queue stuck", "priority": "P1"}},
            IncidentSource.OPSGENIE,
            IncidentSeverity.CRITICAL,
            "Queue stuck",
        ),
    ],
)
def test_each_monitoring_source_is_recognised_and_parsed(
    payload: dict, source: IncidentSource, severity: IncidentSeverity, title: str
) -> None:
    assert PARSER.detect_source(payload) == source
    incident = PARSER.parse(payload, source)
    assert (incident.source, incident.severity, incident.title) == (
        source,
        severity,
        title,
    )


def test_a_payload_of_no_known_source_is_generic() -> None:
    assert PARSER.detect_source({"message": "boom"}) == IncidentSource.GENERIC


def test_opsgenie_tags_are_a_list_of_strings() -> None:
    # OpsGenie sends ["critical", "team:payments"]: parsing used to raise
    # ValueError (dict() of strings), so the whole alert was refused.
    incident = PARSER.parse(
        {
            "alert": {
                "alertId": "og2",
                "message": "Payment timeout",
                "tags": ["critical", "team:payments", 3],
            }
        },
        IncidentSource.OPSGENIE,
    )
    assert incident.tags == {"critical": "", "team": "payments"}
    assert PARSER.parse({"alert": {"tags": "x"}}, IncidentSource.OPSGENIE).tags == {}


def test_a_grafana_payload_without_alerts_still_parses() -> None:
    incident = PARSER.parse({"alerts": []}, IncidentSource.GRAFANA)
    assert (incident.id, incident.title) == ("unknown", "Grafana alert")


def test_a_generic_stack_trace_names_the_innermost_frame_first() -> None:
    trace = (
        "Traceback (most recent call last):\n"
        '  File "app/main.py", line 10, in handle\n'
        '  File "app/pricing.py", line 42, in total\n'
        "ZeroDivisionError: division by zero\n"
    )
    incident = PARSER.parse({"id": "g1", "message": "boom", "stacktrace": trace})
    assert [(f.file, f.line, f.function) for f in incident.stack_frames] == [
        ("app/pricing.py", 42, "total"),
        ("app/main.py", 10, "handle"),
    ]
    assert incident.faulting_function == "total"


# --- the pipeline --------------------------------------------------------------------


SENTRY = {
    "event": {
        "event_id": "e1",
        "title": "TypeError",
        "level": "error",
        "exception": {
            "values": [
                {
                    "type": "TypeError",
                    "value": "price is None",
                    "stacktrace": {
                        "frames": [
                            {
                                "filename": "app/pricing.py",
                                "function": "total",
                                "lineno": 8,
                            }
                        ]
                    },
                }
            ]
        },
        "breadcrumbs": {
            "values": [{"category": "http", "data": {"token": "t-1", "url": "/pay"}}]
        },
        "request": {
            "url": "/pay",
            "password": "hunter2",
            "nested": {"api_key": "k-1", "note": "x"},
            "items": [{"secret": "s"}, 3],
            "count": 2,
        },
    }
}


def test_a_webhook_becomes_a_test_and_redacted_fixtures() -> None:
    handler = WebhookHandler(framework=TestFramework.PYTEST)
    result = handler.handle(SENTRY)
    assert result.status == PipelineStatus.GENERATED
    assert result.test.file_path.startswith("tests/regression/test_incident_")
    by_name = {f.name.split("_", 1)[0]: f for f in result.fixtures}
    request = by_name["request"].data
    assert request["password"] == "REDACTED"
    assert request["nested"]["api_key"] == "REDACTED"
    assert request["items"][0]["secret"] == "REDACTED" and request["items"][1] == 3
    assert request["count"] == 2
    crumbs = by_name["breadcrumbs"].data["breadcrumbs"]
    assert crumbs[0]["data"]["token"] == "REDACTED"
    assert (
        json.loads(FixtureBuilder().to_json(by_name["context"]))["incident_id"] == "e1"
    )
    assert handler.get_stats()["generated"] == 1
    assert len(handler.history) == 1


def test_fixtures_are_kept_as_sent_when_redaction_is_off() -> None:
    fixtures = FixtureBuilder(redact_pii=False).build(
        PARSER.parse(SENTRY, IncidentSource.SENTRY)
    )
    request = next(f for f in fixtures if f.name.startswith("request_"))
    assert request.data["password"] == "hunter2"


def test_an_incident_already_covered_by_a_test_is_skipped(tmp_path: Path) -> None:
    tests = tmp_path / "tests"
    tests.mkdir()
    (tests / "test_pricing.py").write_text(
        "def test_total_type_error():\n    # TypeError in total\n    total()\n",
        encoding="utf-8",
    )
    handler = WebhookHandler(
        dedup_checker=DedupChecker(test_dirs=[tests], similarity_threshold=0.1),
        framework_for=lambda incident: TestFramework.VITEST,
    )
    result = handler.handle(SENTRY, IncidentSource.SENTRY)
    assert result.status == PipelineStatus.SKIPPED
    assert result.dedup.is_duplicate


def test_a_payload_or_a_generator_that_fails_is_reported() -> None:
    handler = WebhookHandler()
    bad = handler.handle({"event": {"exception": {"values": ["not a dict"]}}})
    assert bad.status == PipelineStatus.FAILED and bad.error.startswith("Parse error")

    def explode(incident: Incident) -> TestFramework:
        raise RuntimeError("no stack")

    failing = WebhookHandler(framework_for=explode).handle(SENTRY)
    assert failing.status == PipelineStatus.FAILED
    assert failing.error == "Generation error: no stack"
    assert handler.get_stats()["failed"] == 1


# --- frameworks --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("files", "framework"),
    [
        (["pytest.ini"], TestFramework.PYTEST),
        (["jest.config.ts"], TestFramework.JEST),
        (["vitest.config.ts"], TestFramework.VITEST),
        (["pom.xml"], TestFramework.JUNIT5),
        (["go.mod"], TestFramework.GO_TEST),
        (["Cargo.toml"], TestFramework.CARGO_TEST),
        (["App.csproj"], TestFramework.XUNIT),
        ([".mocharc.yml"], TestFramework.MOCHA),
        (["README.md"], TestFramework.PYTEST),
    ],
)
def test_the_generator_reads_the_framework_from_the_file_list(
    files: list[str], framework: TestFramework
) -> None:
    assert TestGenerator().detect_framework(files) == framework


@pytest.mark.parametrize(
    ("framework", "path_part"),
    [
        (TestFramework.UNITTEST, ".py"),
        (TestFramework.JEST, ".test."),
        (TestFramework.MOCHA, ".js"),
        (TestFramework.JUNIT5, ".java"),
        (TestFramework.GO_TEST, "_test.go"),
        (TestFramework.XUNIT, ".cs"),
        (TestFramework.CARGO_TEST, ".rs"),
    ],
)
def test_each_framework_gets_a_skeleton_of_its_own_language(
    framework: TestFramework, path_part: str
) -> None:
    incident = PARSER.parse(SENTRY, IncidentSource.SENTRY)
    test = TestGenerator().generate(incident, framework)
    assert test.framework == framework and path_part in test.file_path


def test_a_mocha_project_and_a_ruby_project_are_recognised(tmp_path: Path) -> None:
    js = tmp_path / "js"
    js.mkdir()
    (js / ".mocharc.json").write_text("{}", encoding="utf-8")
    assert stacks.detect_framework(js, "src/a.ts") == TestFramework.MOCHA
    (js / "package.json").write_text(
        '{"devDependencies": {"jest": "1"}}', encoding="utf-8"
    )
    assert stacks.detect_framework(js, "src/a.ts") == TestFramework.JEST
    ruby = tmp_path / "rb"
    ruby.mkdir()
    (ruby / "Gemfile").write_text("source 'x'\n", encoding="utf-8")
    assert stacks.detect_framework(ruby, None) == TestFramework.RSPEC


def test_unreadable_folders_and_files_are_passed_over(
    tmp_path: Path, monkeypatch
) -> None:
    (tmp_path / "locked").mkdir()
    (tmp_path / "pom.xml").write_text("<testng/>", encoding="utf-8")
    real_iterdir, real_read = Path.iterdir, Path.read_text

    def iterdir(self: Path):
        if self.name == "locked":
            raise PermissionError("locked")
        return real_iterdir(self)

    def read_text(self: Path, *args, **kwargs):
        if self.name == "pom.xml":
            raise PermissionError("locked")
        return real_read(self, *args, **kwargs)

    monkeypatch.setattr(Path, "iterdir", iterdir)
    monkeypatch.setattr(Path, "read_text", read_text)
    # The build file cannot be read: TestNG is not seen, JUnit is the default.
    assert stacks.detect_framework(tmp_path, "src/A.java") == TestFramework.JUNIT5


# --- the Sentry feed ------------------------------------------------------------------------


def test_breadcrumbs_that_are_not_objects_are_left_out() -> None:
    incident = Incident(
        id="1",
        source=IncidentSource.SENTRY,
        title="x",
        breadcrumbs=["text", {"category": "ui", "message": "clicked pay"}],
        stack_frames=[StackFrame(file="a.py")],
    )
    assert len(_breadcrumbs(incident)) == 1


def test_sentry_odd_answers_still_give_cards(tmp_path: Path) -> None:
    api = "https://sentry.acme.test/api/0"
    answers = {
        f"{api}/projects/acme/api/issues/": [
            "not an issue",
            {
                "id": "11",
                "title": "KeyError: sku",
                "permalink": "https://sentry.acme.test/issues/11/",
            },
            {"id": "12", "title": "ValueError: qty"},
        ],
        f"{api}/issues/11/events/latest/": {
            "entries": [
                {"type": "breadcrumbs", "data": {"values": [{"message": "GET /cart"}]}},
            ]
        },
        f"{api}/issues/12/events/latest/": {
            "entries": [{"type": "exception", "data": {"values": ["not an object"]}}]
        },
    }

    async def get(url: str, params):
        return answers[url]

    result = asyncio.run(
        sentry_events(
            get,
            SentryTarget("sentry.acme.test", "acme", "api"),
            "2026-11-01T00:00:00Z",
            lambda key: False,
            tmp_path,
        )
    )
    by_key = {e.key: e for e in result.events}
    assert by_key["incident:sentry:11"].url == "https://sentry.acme.test/issues/11/"
    assert "GET /cart" in by_key["incident:sentry:11"].description
    # The event could not be read: the issue's title still names the failure.
    assert "ValueError: qty" in by_key["incident:sentry:12"].title
