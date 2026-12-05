"""The project brief sent to a model, and MCP result flattening, on their edges."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from core import mcp_tools, project_brief

# ---------------------------------------------------------------------------
# Project brief
# ---------------------------------------------------------------------------


def test_a_file_that_resolves_outside_the_project_is_not_the_project_s(
    tmp_path, monkeypatch
):
    # What a linked parent folder does: the path is under the project, the
    # file it names is not.
    project = tmp_path / "project"
    (project / "docs").mkdir(parents=True)
    (project / "docs" / "README.md").write_text("notes\n", encoding="utf-8")
    real_resolve = Path.resolve

    def resolve(self, *args, **kwargs):
        if self.name == "README.md":
            return real_resolve(tmp_path / "outside" / "README.md")
        return real_resolve(self, *args, **kwargs)

    monkeypatch.setattr(Path, "resolve", resolve)
    assert project_brief.project_file(project, "docs/README.md") is None


def test_a_path_that_cannot_be_checked_is_refused(tmp_path, monkeypatch):
    (tmp_path / "README.md").write_text("x", encoding="utf-8")

    def broken(self):
        raise OSError("stale handle")

    monkeypatch.setattr(Path, "is_symlink", broken)
    assert project_brief.project_file(tmp_path, "README.md") is None


def test_an_unreadable_file_has_no_head(tmp_path):
    assert project_brief.read_head(tmp_path / "missing.md", 100) == ""


def test_the_stack_comes_from_the_saved_profile(tmp_path, monkeypatch):
    from project import analyzer

    stack = SimpleNamespace(
        languages=["python"], frameworks=["fastapi", "python"], databases=["postgres"]
    )

    class Analyzer:
        def __init__(self, _dir):
            pass

        def load_profile(self):
            return SimpleNamespace(detected_stack=stack)

    monkeypatch.setattr(analyzer, "ProjectAnalyzer", Analyzer)
    assert project_brief._cached_stack(tmp_path) == ["python", "fastapi", "postgres"]


def test_a_profile_that_cannot_be_read_gives_no_stack(tmp_path, monkeypatch):
    from project import analyzer

    class Analyzer:
        def __init__(self, _dir):
            raise ValueError("corrupt profile")

    monkeypatch.setattr(analyzer, "ProjectAnalyzer", Analyzer)
    assert project_brief._cached_stack(tmp_path) == []


def test_a_folder_that_cannot_be_listed(tmp_path):
    missing = tmp_path / "gone"
    assert project_brief._manifest_stack(missing) == []
    assert project_brief._top_level_layout(missing) == []


def test_a_crowded_top_level_is_cut_and_a_long_brief_is_capped(tmp_path, monkeypatch):
    for n in range(project_brief.MAX_TOP_LEVEL_ENTRIES + 5):
        (tmp_path / f"f{n:03}.txt").write_text("", encoding="utf-8")
    assert project_brief._top_level_layout(tmp_path)[-1] == "…"

    monkeypatch.setattr(project_brief, "CONTEXT_BUDGET", 50)
    assert project_brief.build_project_brief(tmp_path).text.endswith("\n[…]")


# ---------------------------------------------------------------------------
# MCP tools
# ---------------------------------------------------------------------------


def test_custom_servers_that_are_not_a_list_are_ignored():
    assert mcp_tools._parse_custom_mcp_servers('{"name": "x"}') == []


def test_no_project_and_an_unreadable_env_file(tmp_path, monkeypatch):
    assert mcp_tools._read_project_env_servers(None) == []
    env = tmp_path / ".workpilot" / ".env"
    env.parent.mkdir()
    env.write_text("CUSTOM_MCP_SERVERS=[]\n", encoding="utf-8")

    def broken(self, *args, **kwargs):
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "read_text", broken)
    assert mcp_tools._read_project_env_servers(str(tmp_path)) == []


@pytest.mark.parametrize(
    ("result", "text"),
    [
        ({"content": [], "structuredContent": {"n": 1}}, '{"n": 1}'),
        ({"content": [], "structured_content": {1, 2}}, str({1, 2})),
        ({"content": []}, ""),
        ({"content": [{"type": "image"}, {"text": "hi"}]}, "[image]\nhi"),
        (
            SimpleNamespace(content=[SimpleNamespace(type="resource", text=None)]),
            "[resource]",
        ),
    ],
)
def test_a_result_is_flattened_to_text(result, text):
    assert mcp_tools._result_to_text(result) == text
