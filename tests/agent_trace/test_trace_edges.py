"""Edges of the Agent Trace: git answers it cannot use and files it must not read."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from agent_trace import (
    attribution_line,
    note_tool_write,
    read_records,
    record_session,
    session_start,
    summarize,
    write_summary,
)
from agent_trace import diff as trace_diff
from agent_trace import record as trace_record
from agent_trace import session as trace_session
from agent_trace import summary as trace_summary
from agent_trace.session import START_FILE, WRITES_FILE, load_writes

MODEL = "anthropic/claude-sonnet-5-5"


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()


def _commit(repo: Path, message: str) -> str:
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", message)
    return _git(repo, "rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "wt"
    root.mkdir()
    _git(root, "init", "-q", "-b", "main")
    _git(root, "config", "user.email", "t@example.test")
    _git(root, "config", "user.name", "t")
    (root / "app.py").write_text("def a():\n    return 1\n", encoding="utf-8")
    _commit(root, "base")
    spec = tmp_path / "spec"
    spec.mkdir()
    return root, spec


def _session(root: Path, spec: Path) -> tuple[str, str]:
    base = session_start(spec, root)
    (root / "app.py").write_text(
        "def a():\n    return 1\n\n\ndef b():\n    return 2\n", encoding="utf-8"
    )
    head = _commit(root, "work")
    record_session(root, spec, base=base, head=head, model_id=MODEL)
    return base, head


class TestSession:
    def test_without_a_spec_the_head_is_returned_and_nothing_written(self, repo):
        root, spec = repo
        assert session_start(None, root) == _git(root, "rev-parse", "HEAD")
        assert not any(spec.rglob("*"))

    def test_large_linked_or_binary_untracked_files_are_not_read(self, repo, tmp_path):
        root, spec = repo
        (root / "big.txt").write_text("x" * (300 * 1024), encoding="utf-8")
        (root / "bin.dat").write_bytes(b"\xff\xfe\x00")
        outside = tmp_path / "secret.txt"
        outside.write_text("secret line\n", encoding="utf-8")
        try:
            (root / "link.txt").symlink_to(outside)
        except (OSError, NotImplementedError):
            pass
        (root / "notes.txt").write_text("a note\n", encoding="utf-8")
        session_start(spec, root)
        start = json.loads(
            (trace_session._memory(spec) / START_FILE).read_text(encoding="utf-8")
        )
        assert set(start["human"]) == {"notes.txt"}

    def test_the_person_lines_are_capped(self, repo, monkeypatch):
        root, spec = repo
        monkeypatch.setattr(trace_session, "_MAX_HUMAN_LINES", 2)
        (root / "notes.txt").write_text("a\nb\nc\nd\n", encoding="utf-8")
        session_start(spec, root)
        start = json.loads(
            (trace_session._memory(spec) / START_FILE).read_text(encoding="utf-8")
        )
        assert len(start["human"]["notes.txt"]) == 2

    def test_a_full_writes_file_takes_no_more(self, repo, monkeypatch):
        _, spec = repo
        monkeypatch.setattr(trace_session, "_MAX_WRITES_BYTES", 10)
        note_tool_write(spec, "Write", "a.py")
        note_tool_write(spec, "Write", "b.py")
        text = (trace_session._memory(spec) / WRITES_FILE).read_text(encoding="utf-8")
        assert "a.py" in text and "b.py" not in text

    def test_malformed_write_rows_are_skipped(self, repo):
        root, spec = repo
        memory = trace_session._memory(spec)
        memory.mkdir(parents=True)
        (memory / WRITES_FILE).write_text(
            'not json\n[1]\n{"path": "app.py"}\n{"path": "../outside.py"}\n',
            encoding="utf-8",
        )
        assert load_writes(spec, root) == {"app.py"}


class TestRecord:
    def test_a_range_that_added_nothing_gives_no_record(self, repo):
        root, spec = repo
        base = _git(root, "rev-parse", "HEAD")
        (root / "app.py").write_text("def a():\n", encoding="utf-8")
        head = _commit(root, "only removed")
        assert record_session(root, spec, base=base, head=head, model_id=MODEL) is None

    def test_a_file_git_cannot_show_is_left_out(self, repo, monkeypatch):
        root, spec = repo
        base = _git(root, "rev-parse", "HEAD")
        (root / "app.py").write_text("def a():\n    return 2\n", encoding="utf-8")
        head = _commit(root, "x")
        monkeypatch.setattr(trace_record, "file_lines", lambda *a: None)
        assert record_session(root, spec, base=base, head=head, model_id=MODEL) is None

    def test_a_trace_file_that_cannot_be_opened_is_not_written(self, repo):
        root, spec = repo
        (spec / trace_record.TRACE_FILE).mkdir()
        base = _git(root, "rev-parse", "HEAD")
        (root / "app.py").write_text("def a():\n    return 2\n", encoding="utf-8")
        head = _commit(root, "x")
        assert record_session(root, spec, base=base, head=head, model_id=MODEL)
        assert read_records(spec) == []


class TestDiff:
    def test_a_diff_too_large_is_not_attributed(self, repo, monkeypatch):
        root, _ = repo
        monkeypatch.setattr(trace_diff, "MAX_DIFF_CHARS", 1)
        (root / "app.py").write_text("def a():\n    return 2\n", encoding="utf-8")
        head = _commit(root, "x")
        with pytest.raises(OSError, match="too large"):
            trace_diff.added_ranges(root, "HEAD~1", head)

    def test_a_binary_file_has_no_lines(self, repo):
        root, _ = repo
        (root / "blob.bin").write_bytes(b"a\x00b")
        _commit(root, "bin")
        assert trace_diff.file_lines(root, "HEAD", "blob.bin") is None


class TestSummary:
    def test_a_moved_range_is_not_searched_in_a_huge_file(self, monkeypatch):
        monkeypatch.setattr(trace_summary, "_MAX_SCAN_LINES", 1)
        assert trace_summary._find(["a", "b"], 5, 1, "sha256:x") is None

    def test_git_failing_gives_no_summary(self, repo, monkeypatch):
        root, spec = repo
        _session(root, spec)

        def fail(*args):
            raise OSError("git gone")

        monkeypatch.setattr(trace_summary, "added_ranges", fail)
        assert summarize(root, spec) is None

    def test_malformed_ranges_are_ignored(self, repo):
        root, spec = repo
        base, _ = _session(root, spec)
        (record,) = read_records(spec)
        record["files"][0]["conversations"][0]["ranges"] = [{"start_line": "x"}]
        (spec / trace_record.TRACE_FILE).write_text(
            json.dumps(record) + "\n", encoding="utf-8"
        )
        summary = summarize(root, spec)
        assert summary["totals"]["ai"] == 0 and summary["totals"]["unknown"] > 0

    def test_write_summary_never_raises(self, repo, monkeypatch):
        root, spec = repo

        def broken(*args):
            raise ValueError("bad record")

        monkeypatch.setattr(trace_summary, "summarize", broken)
        assert write_summary(root, spec) is None

    def test_a_summary_copy_that_cannot_be_written_is_skipped(self, repo, tmp_path):
        root, spec = repo
        _session(root, spec)
        missing = tmp_path / "gone"
        summary = write_summary(root, spec, missing)
        assert summary is not None
        assert (spec / trace_summary.SUMMARY_FILE).is_file()
        assert not missing.exists()

    def test_the_person_share_is_named(self):
        line = attribution_line(
            {"totals": {"added": 10, "ai": 6, "human": 4}, "models": {}}
        )
        assert "60% of the 10 added lines" in line and "40% from the person" in line
