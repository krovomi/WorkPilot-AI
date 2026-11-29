"""The i18n runner's protocol: progress events, then one result, translation
or error line."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "i18n_runner.py"
    spec = importlib.util.spec_from_file_location("i18n_runner_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _lines(out: str) -> list[tuple[str, object]]:
    rows = []
    for line in out.splitlines():
        prefix, _, payload = line.partition(":")
        rows.append((prefix, json.loads(payload)))
    return rows


def _run(mod, monkeypatch, *argv) -> None:
    monkeypatch.setattr(sys, "argv", ["i18n_runner.py", *argv])
    mod.main()


def test_a_scan_reports_progress_then_the_result(mod, tmp_path, monkeypatch, capsys):
    seen = {}

    def audit(project_path, reference_locale, emit):
        seen["args"] = (project_path, reference_locale)
        emit("Reading src/app.tsx")
        return {"issues": [{"key": "title"}], "filesScanned": 3}

    monkeypatch.setattr(mod, "audit", audit)
    _run(mod, monkeypatch, "--project-path", str(tmp_path), "--reference-locale", "fr")
    assert seen["args"] == (tmp_path, "fr")
    assert _lines(capsys.readouterr().out) == [
        (
            "I18N_EVENT",
            {"type": "start", "data": {"status": "Discovering source files..."}},
        ),
        ("I18N_EVENT", {"type": "progress", "data": {"status": "Reading src/app.tsx"}}),
        ("I18N_EVENT", {"type": "complete", "data": {"issues": 1, "filesScanned": 3}}),
        ("I18N_RESULT", {"issues": [{"key": "title"}], "filesScanned": 3}),
    ]


def test_translate_writes_the_named_locales(mod, tmp_path, monkeypatch, capsys):
    seen = {}

    def translate(project_path, reference, locales):
        seen["args"] = (reference, locales)
        return {"written": 2}

    monkeypatch.setattr(mod, "translate_catalogs", translate)
    _run(
        mod,
        monkeypatch,
        "--project-path",
        str(tmp_path),
        "--translate",
        "--locales",
        "de,pt-BR",
    )
    assert seen["args"] == ("en", ["de", "pt-BR"])
    assert _lines(capsys.readouterr().out)[-1] == ("I18N_TRANSLATE", {"written": 2})


def test_translate_without_locales_means_all(mod, tmp_path, monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(
        mod, "translate_catalogs", lambda p, r, locales: seen.setdefault("l", locales)
    )
    _run(mod, monkeypatch, "--project-path", str(tmp_path), "--translate")
    assert seen["l"] is None


@pytest.mark.parametrize(
    "argv",
    [
        ["--reference-locale", "en;rm -rf"],
        ["--locales", "de,../../etc"],
    ],
)
def test_an_invalid_locale_is_refused(mod, tmp_path, monkeypatch, capsys, argv):
    with pytest.raises(SystemExit):
        _run(mod, monkeypatch, "--project-path", str(tmp_path), *argv)
    assert _lines(capsys.readouterr().out) == [("I18N_ERROR", "Invalid locale")]


def test_a_missing_project_is_refused(mod, tmp_path, monkeypatch, capsys) -> None:
    with pytest.raises(SystemExit):
        _run(mod, monkeypatch, "--project-path", str(tmp_path / "missing"))
    ((prefix, message),) = _lines(capsys.readouterr().out)
    assert prefix == "I18N_ERROR"
    assert message.startswith("Project path does not exist")


def test_a_failing_scan_ends_on_an_error_line(mod, tmp_path, monkeypatch, capsys):
    def audit(*args, **kwargs):
        raise ValueError("locale file is not JSON")

    monkeypatch.setattr(mod, "audit", audit)
    with pytest.raises(SystemExit) as exit_info:
        _run(mod, monkeypatch, "--project-path", str(tmp_path))
    assert exit_info.value.code == 1
    assert _lines(capsys.readouterr().out)[-1] == (
        "I18N_ERROR",
        "locale file is not JSON",
    )
