"""The code index at its edges: git that does not answer, files that vanish or cannot be read, caps, the secret scan that fails, declarations a chunker cannot close, the MCP server's bad lines."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path

import harness.tools.code_search_mcp as mcp
import pytest
from harness.application import code_search
from harness.application.code_search import index_for, list_files, search_code
from harness.domain.code_chunks import chunk_file


@pytest.fixture(autouse=True)
def _fresh_indexes():
    code_search.clear_indexes()
    yield
    code_search.clear_indexes()


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# -- listing and reading ----------------------------------------------------------------


def test_without_git_the_folder_is_walked_up_to_its_cap(tmp_path: Path, monkeypatch):
    import foundation.git_executable as git_executable

    def no_git(*_args, **_kwargs):
        raise FileNotFoundError("git")

    monkeypatch.setattr(git_executable, "run_git", no_git)
    for name in ("a.py", "b.py", "c.py"):
        _write(tmp_path, name, "x = 1\n")
    monkeypatch.setattr(code_search, "_WALK_MAX_FILES", 2)
    assert list_files(tmp_path) == ["a.py", "b.py"]


def test_a_file_that_cannot_be_read_holds_no_chunk(tmp_path: Path, monkeypatch):
    locked = _write(tmp_path, "locked.py", "def hidden():\n    return 1\n")
    read_bytes = Path.read_bytes

    def refuse(self):
        if self.name == "locked.py":
            raise PermissionError("locked")
        return read_bytes(self)

    monkeypatch.setattr(Path, "read_bytes", refuse)
    assert code_search._read_text(locked) is None


def test_a_file_gone_between_the_listing_and_the_read_is_passed_over(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path, "kept.py", "def kept():\n    return 1\n")
    monkeypatch.setattr(code_search, "list_files", lambda _root: ["gone.py", "kept.py"])
    index = index_for(tmp_path)
    index.refresh()
    assert index.files == 1


def test_the_index_stops_at_its_byte_cap(tmp_path: Path, monkeypatch):
    _write(tmp_path, "a.py", "def a():\n    return 1\n")
    _write(tmp_path, "b.py", "def b():\n    return 2\n")
    monkeypatch.setattr(code_search, "MAX_INDEX_BYTES", 30)
    index = index_for(tmp_path)
    index.refresh()
    assert index.files == 1 and index.capped is True


def test_a_symbol_defined_twice_survives_one_of_its_files_changing(tmp_path: Path):
    _write(tmp_path, "a.py", "def shared():\n    return 1\n")
    second = _write(tmp_path, "b.py", "def shared():\n    return 2\n")
    index = index_for(tmp_path)
    index.refresh()
    second.write_text("def other():\n    return 22\n", encoding="utf-8")
    os.utime(second, ns=(1, 1))
    index.refresh()
    assert "a.py" in search_code(tmp_path, "shared", max_chars=4_000)


def test_many_files_gone_compact_the_index(tmp_path: Path):
    files = [_write(tmp_path, f"m{n}.py", f"v{n} = {n}\n") for n in range(1_002)]
    index = index_for(tmp_path)
    index.refresh()
    for path in files[1:]:
        path.unlink()
    index.refresh()
    assert index.files == 1
    assert "m0.py" in search_code(tmp_path, "v0", max_chars=4_000)


# -- excerpts --------------------------------------------------------------------------------


def test_an_excerpt_of_a_file_gone_since_ranking_says_so(tmp_path: Path, monkeypatch):
    gone = _write(tmp_path, "gone.py", "def vanished():\n    return 1\n")
    index_for(tmp_path).refresh()
    # The file goes after the ranking read it, before its excerpt is cut.
    monkeypatch.setattr(code_search.CodeIndex, "_refresh", lambda _self: None)
    gone.unlink()
    text = search_code(tmp_path, "vanished", max_chars=4_000)
    assert "(the file can no longer be read)" in text


def test_long_lines_are_cut_and_far_lines_elided(tmp_path: Path):
    body = ["def spread():", "    marker = 1"]
    body += [f"    filler_{n} = {n}" for n in range(60)]
    body += ["    tail = 'x" + "y" * 300 + "'  # marker", "    return marker"]
    _write(tmp_path, "spread.py", "\n".join(body) + "\n")
    text = search_code(tmp_path, "marker", max_chars=8_000)
    assert "\n…\n" in text
    assert "y…" in text and "y" * 250 not in text


def test_a_secret_scan_that_fails_on_an_excerpt_withholds_the_code(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path, "a.py", "def leak():\n    return 1\n")

    def failing(_text):
        raise RuntimeError("scan broke")

    monkeypatch.setattr(code_search, "_secret_mask", lambda: failing)
    text = search_code(tmp_path, "leak", max_chars=4_000)
    assert code_search._WITHHELD in text
    assert "return 1" not in text


# -- chunks of brace languages ------------------------------------------------------------------


def _chunks(path: str, text: str) -> list[tuple[int, int, str, str]]:
    return [(c.start, c.end, c.kind, c.symbol) for c in chunk_file(path, text)]


def test_a_signature_too_long_to_read_is_plain_code():
    params = "\n".join(f"  p{n}: number," for n in range(14))
    found = _chunks("a.ts", f"function long(\n{params}\n) {{\n  return 1;\n}}\n")
    assert all(kind != "function" for _s, _e, kind, _n in found)


def test_an_abstract_method_has_no_chunk_of_its_own():
    text = "abstract class Job {\n  abstract run(): void;\n  stop() {\n    return 1;\n  }\n}\n"
    assert _chunks("b.ts", text) == [
        (1, 2, "class", "Job"),
        (3, 5, "method", "Job.stop"),
    ]


def test_a_body_left_open_runs_to_the_end_of_the_file():
    assert _chunks("c.ts", "function open() {\n  return 1;\n") == [
        (1, 2, "function", "open")
    ]
    assert _chunks("g.ts", "const open = () => {\n  return 1\n") == [
        (1, 2, "function", "open")
    ]
    assert all(
        kind != "function"
        for _s, _e, kind, _n in _chunks("d.ts", "function bare()\nconst x = 1\n")
    )


def test_a_statement_ends_where_its_braces_close():
    text = "const add = (a, b) => {\n  return a + b\n}\nconst next = 2\n"
    assert _chunks("f.ts", text)[0] == (1, 3, "function", "add")
    late = "const late = () =>\n" + "  1 +\n" * 14 + "  1;\n"
    assert all(kind != "function" for _s, _e, kind, _n in _chunks("e.ts", late))


def test_a_keyword_is_never_a_member_name():
    text = "class Gate {\n  switch (k) {\n  }\n  ok() {\n    return 1;\n  }\n}\n"
    found = _chunks("h.ts", text)
    assert (4, 6, "method", "Gate.ok") in found
    assert not any(name.endswith("switch") for *_rest, name in found)


# -- the MCP server ---------------------------------------------------------------------------------


def test_a_page_cap_that_is_not_a_number_is_the_default(monkeypatch):
    monkeypatch.setenv("MAX_MCP_OUTPUT_TOKENS", "lots")
    assert mcp.page_chars() == mcp.PAGE_CHARS


def test_the_root_comes_from_the_argument_or_the_environment(
    tmp_path: Path, monkeypatch
):
    monkeypatch.setenv(mcp.ROOT_ENV, str(tmp_path))
    assert mcp.resolve_root() == tmp_path.resolve()
    assert mcp.resolve_root(str(tmp_path / "x")) == (tmp_path / "x").resolve()


def test_params_that_are_not_an_object_and_a_ping(tmp_path: Path):
    bad = mcp.handle(tmp_path, {"id": 1, "method": "tools/list", "params": "all"})
    assert bad["error"]["code"] == -32602
    assert mcp.handle(tmp_path, {"id": 2, "method": "ping"})["result"] == {}


def test_a_real_stream_is_read_in_utf8_and_a_test_stream_is_kept():
    raw = io.TextIOWrapper(io.BytesIO(), encoding="latin-1")
    assert mcp._utf8(raw).encoding == "utf-8"
    plain = io.StringIO()
    assert mcp._utf8(plain) is plain


def test_a_warm_up_that_fails_is_only_logged(tmp_path: Path, monkeypatch, capsys):
    def broken(_self):
        raise OSError("index broke")

    monkeypatch.setattr(code_search.CodeIndex, "refresh", broken)
    mcp._warm(tmp_path)
    assert "index broke" in capsys.readouterr().err


def test_blank_lines_bad_requests_and_a_failing_call_do_not_stop_the_server(
    tmp_path: Path, monkeypatch
):
    def failing(_root, message):
        raise RuntimeError(f"bad {message['id']}")

    lines = [
        "",
        json.dumps([1]),
        json.dumps({"method": "notifications/initialized"}),
        json.dumps({"id": 7, "method": "ping"}),
    ]
    stdout = io.StringIO()
    real = mcp.handle
    monkeypatch.setattr(
        mcp,
        "handle",
        lambda root, message: (
            real(root, message) if "id" not in message else failing(root, message)
        ),
    )
    mcp.serve(tmp_path, io.StringIO("\n".join(lines) + "\n"), stdout)
    first, second = [json.loads(line) for line in stdout.getvalue().splitlines()]
    assert first["error"]["code"] == -32600
    assert second == {
        "jsonrpc": "2.0",
        "id": 7,
        "error": {"code": -32603, "message": "bad 7"},
    }
