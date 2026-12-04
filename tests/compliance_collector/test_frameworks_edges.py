"""Framework edges: each malformed part named, and a project file over its size."""

from __future__ import annotations

from pathlib import Path

import pytest
from compliance_collector import frameworks
from compliance_collector.frameworks import load_frameworks, parse_framework

CONTROL = {"id": "A", "title": "A", "evidence": ["change"]}


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (["not", "a", "mapping"], "a framework is a mapping"),
        ({"id": "ok", "controls": ["text"]}, "a control is a mapping"),
        (
            {"id": "ok", "controls": [{"title": "A", "evidence": ["change"]}]},
            "a control needs an id",
        ),
        (
            {"id": "ok", "controls": [{**CONTROL, "evidence": [[]]}]},
            "each evidence requirement lists kinds",
        ),
        ({"id": "ok", "controls": [CONTROL, CONTROL, CONTROL]}, "more than 2 controls"),
    ],
)
def test_each_malformed_part_is_named(data, message, monkeypatch):
    monkeypatch.setattr(frameworks, "MAX_CONTROLS", 2)
    with pytest.raises(ValueError, match=message):
        parse_framework(data, "test")


def test_a_project_file_over_its_size_is_skipped_and_named(tmp_path: Path, monkeypatch):
    folder = tmp_path.joinpath(*frameworks.PROJECT_DIR)
    folder.mkdir(parents=True)
    (folder / "big.yaml").write_text("id: big\n", encoding="utf-8")
    monkeypatch.setattr(frameworks, "MAX_FILE_BYTES", 2)
    loaded, errors = load_frameworks(tmp_path)
    assert "big" not in loaded
    assert errors == [".workpilot/compliance/frameworks/big.yaml: larger than 256 KB"]
