"""WinDev support on trees, skills and texts that fall outside the usual case."""

from __future__ import annotations

import importlib
from pathlib import Path

from windev import project as windev_project
from windev import windev_section
from windev.integrity import FileChange, check_change
from windev.project import detect_project
from windev.skills import STAGE_DIR, stage_skills
from windev.text_format import parse_text_element, wlangage_source

from tests.windev.samples import HEADER

windev_skills = importlib.import_module("windev.skills")
windev_prompt = importlib.import_module("windev.prompt")


def test_files_that_are_no_element_are_not_counted(text_project: Path):
    before = detect_project(text_project)
    (text_project / "README.txt").write_text("notes", encoding="utf-8")

    after = detect_project(text_project)

    assert before is not None and after is not None
    assert after.elements == before.elements


def test_the_element_count_stops_at_its_bound(text_project: Path, monkeypatch):
    monkeypatch.setattr(windev_project, "_MAX_ELEMENTS", 1)

    project = detect_project(text_project)

    assert project is not None and sum(project.elements.values()) == 1


def test_a_tree_that_cannot_be_read_is_no_project(tmp_path: Path, monkeypatch):
    def unreadable(project_dir):
        raise PermissionError(13, "denied")

    monkeypatch.setattr(windev_project, "find_project_files", unreadable)

    assert detect_project(tmp_path) is None


def test_skills_staged_outside_the_project_are_named_by_their_full_path(
    text_project: Path, tmp_path_factory
):
    spec = tmp_path_factory.mktemp("elsewhere")

    section = windev_section(text_project, spec)

    assert f"`{(spec / STAGE_DIR / 'wlangage' / 'SKILL.md').as_posix()}`" in section


def test_a_detection_that_fails_gives_no_section(tmp_path: Path, monkeypatch):
    def broken(project_dir):
        raise ValueError("odd project file")

    monkeypatch.setattr(windev_prompt, "detect_project", broken)

    assert windev_section(tmp_path) == ""


def test_a_skill_that_is_nowhere_or_cannot_be_copied_is_left_out(
    tmp_path: Path, monkeypatch
):
    assert windev_skills._source("no-such-skill") is None

    monkeypatch.setattr(windev_skills, "SKILLS", ("no-such-skill", "wlangage"))

    def full_disk(source, target):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(windev_skills.shutil, "copyfile", full_disk)

    assert stage_skills(tmp_path) == []


def test_a_dash_line_that_names_an_item_closes_the_previous_one():
    text = (
        HEADER + "info :\n"
        " name : COL_Outils\n"
        "procedures :\n"
        " - name : Premiere\n"
        "   code : |1-\n"
        "    A()\n"
        "   type : 1\n"
        " - name : Seconde\n"
        "   code : |1-\n"
        "    B()\n"
        "   type : 1\n"
    )

    element = parse_text_element(text)

    assert [(b.owner, b.code) for b in element.blocks] == [
        ("Premiere", "A()"),
        ("Seconde", "B()"),
    ]


def test_pasted_wlangage_comes_back_as_it_is():
    assert wlangage_source("RENVOYER 1") == "RENVOYER 1"


def test_a_change_outside_windev_has_no_problem():
    assert check_change(FileChange("docs/notes.txt", b"a", b"b")) == []
