"""Notebook runs that end early (timeout, no notebook written, Quarto) and
the edges of the checks, the refactor proposals, the history and formats."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from notebook_agent import executor, formats, history, outputs, refactor
from notebook_agent.dataflow import analyze_dataflow
from notebook_agent.executor import execute_notebook, read_executed
from notebook_agent.model import CellType, NotebookCell, ParsedNotebook
from notebook_agent.notebook_handler import NotebookHandler


def _ipynb(path: Path, kernel: str = "python3") -> Path:
    path.write_text(
        json.dumps(
            {
                "metadata": {"kernelspec": {"name": kernel, "language": "python"}},
                "nbformat": 4,
                "cells": [
                    {
                        "cell_type": "code",
                        "execution_count": 1,
                        "source": "x = 1",
                        "outputs": [],
                        "metadata": {},
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    return path


class _Process:
    pid = 1

    def __init__(self, behaviour):
        self.behaviour = behaviour
        self.returncode = 0
        self.calls = 0

    def communicate(self, timeout=None):
        self.calls += 1
        return self.behaviour(self)

    def wait(self, timeout=None):
        return 0


def _popen(run, kernels: str | None = '{"kernelspecs": {"python3": {}}}'):
    def popen(argv, **kwargs):
        if argv[1] == "kernelspec":
            return _Process(lambda p: ((kernels or "").encode(), b""))
        return _Process(lambda p: run(p, argv))

    return popen


@pytest.fixture
def jupyter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    bin_dir = tmp_path / ".venv" / "bin"
    bin_dir.mkdir(parents=True)
    (bin_dir / "jupyter").write_text("", encoding="utf-8")
    monkeypatch.setattr(executor, "is_windows", lambda: False)


def test_a_run_past_its_budget_is_a_timeout(
    tmp_path: Path, jupyter: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    killed: list[int] = []
    monkeypatch.setattr(executor, "_kill_group", lambda p: killed.append(p.pid))

    def slow(process, argv):
        if process.calls == 1:
            raise subprocess.TimeoutExpired(argv, 1)
        raise subprocess.TimeoutExpired(argv, 10)

    run = execute_notebook(tmp_path, _ipynb(tmp_path / "nb.ipynb"), popen=_popen(slow))
    assert run.status == "timeout"
    assert killed == [1]
    assert "skip-execution" in run.hint


def test_a_runner_that_cannot_start(tmp_path: Path, jupyter: None) -> None:
    def popen(argv, **kwargs):
        if argv[1] == "kernelspec":
            raise OSError("exec format error")
        raise OSError("exec format error")

    run = execute_notebook(tmp_path, _ipynb(tmp_path / "nb.ipynb"), popen=popen)
    assert run.status == "failed"
    assert "the runner could not start" in run.detail


def test_a_runner_that_writes_no_notebook(tmp_path: Path, jupyter: None) -> None:
    def nothing(process, argv):
        process.returncode = 1
        return b"Traceback: boom", b""

    run = execute_notebook(
        tmp_path, _ipynb(tmp_path / "nb.ipynb"), popen=_popen(nothing, kernels=None)
    )
    assert run.status == "failed"
    assert "exited with code 1 and wrote no notebook" in run.detail
    assert "boom" in run.output_tail


def test_installed_kernels_when_jupyter_fails_or_answers_garbage(
    tmp_path: Path,
) -> None:
    def failing(argv, **kwargs):
        process = _Process(lambda p: (b"", b""))
        process.returncode = 2
        return process

    assert executor._installed_kernels("jupyter", tmp_path, failing) is None

    def garbage(argv, **kwargs):
        return _Process(lambda p: (b"no json {here", b""))

    assert executor._installed_kernels("jupyter", tmp_path, garbage) is None


def test_quarto_render(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(executor, "find_executable", lambda name: None)
    qmd = tmp_path / "report.qmd"
    qmd.write_text("# Report\n\n```{python}\nx = 1\n```\n", encoding="utf-8")
    assert execute_notebook(tmp_path, qmd).status == "no_runner"

    monkeypatch.setattr(executor, "find_executable", lambda name: "/bin/quarto")
    executed = {
        "cells": [
            {"cell_type": "markdown", "source": "# Report", "metadata": {}},
            {
                "cell_type": "code",
                "execution_count": 1,
                "source": "x = 1",
                "outputs": [{"output_type": "stream", "name": "stdout", "text": "1"}],
                "metadata": {},
            },
        ]
    }

    def render(process, argv):
        out_dir = Path(argv[argv.index("--output-dir") + 1])
        # Quarto names its output after the source, in another case here.
        (out_dir / "Report.ipynb").write_text(json.dumps(executed), encoding="utf-8")
        return b"", b""

    run = execute_notebook(tmp_path, qmd, popen=_popen(render), code_indices=[1])
    assert run.status == "done"
    assert run.runner == "quarto"
    assert [c["cellIndex"] for c in run.cells] == [1]


def test_kill_group_escalates_then_stops(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(executor, "is_windows", lambda: False)
    # Windows has neither process groups nor SIGKILL: the POSIX leg is faked there.
    monkeypatch.setattr(executor.signal, "SIGKILL", 9, raising=False)
    sent: list[int] = []

    def killpg(pid, sig):
        sent.append(sig)

    class Stubborn:
        pid = 42

        def wait(self, timeout=None):
            raise subprocess.TimeoutExpired("x", timeout)

    monkeypatch.setattr(executor.os, "killpg", killpg, raising=False)
    executor._kill_group(Stubborn())
    assert sent == [executor.signal.SIGTERM, executor.signal.SIGKILL]

    def gone(pid, sig):
        raise ProcessLookupError

    monkeypatch.setattr(executor.os, "killpg", gone, raising=False)
    executor._kill_group(Stubborn())

    class Polite(Stubborn):
        def wait(self, timeout=None):
            return 0

    sent.clear()
    monkeypatch.setattr(executor.os, "killpg", killpg, raising=False)
    executor._kill_group(Polite())
    assert sent == [executor.signal.SIGTERM]


def test_unknown_kernel_hint_and_odd_timings() -> None:
    assert executor.kernel_hint("haskell") == (
        "install the kernel for this notebook's language"
    )
    assert executor._seconds({"execution": {"iopub.execute_input": "x"}}) is None


def test_an_empty_cell_is_reported_as_empty() -> None:
    cell = {"cell_type": "code", "execution_count": None, "source": "", "outputs": []}
    run = read_executed({"cells": [cell]}, {"cells": [cell]})
    assert run.cells[0]["status"] == "empty"


# --------------------------------------------------------------------------
# Output checks
# --------------------------------------------------------------------------


def test_output_checks_for_a_gpu_and_a_changed_print() -> None:
    gpu = [{"output_type": "error", "ename": "RuntimeError", "evalue": "CUDA error"}]
    issues, _ = outputs.check_outputs(0, [], gpu)
    assert "needs a GPU" in issues[0]["message"]

    stored = [
        {"output_type": "stream", "name": "stdout", "text": "42"},
        {"output_type": "stream", "name": "stderr", "text": "warn"},
    ]
    fresh = [{"output_type": "stream", "name": "stdout", "text": "43"}]
    issues, matches = outputs.check_outputs(0, stored, fresh)
    assert matches is False
    assert issues[0]["issueType"] == "output_changed"


def test_output_summary_kinds() -> None:
    summary = outputs.summarize(
        [
            {"output_type": "display_data", "data": {"image/png": "..."}},
            {"output_type": "display_data", "data": {"text/html": "<b>x</b>"}},
        ]
    )
    assert summary["kinds"] == ["html", "image"]


# --------------------------------------------------------------------------
# Handler, refactor, history, formats
# --------------------------------------------------------------------------


def _cells(*cells: tuple[CellType, str, int | None]) -> ParsedNotebook:
    nb = ParsedNotebook(path="2024 sales.ipynb", language="python")
    for i, (kind, source, count) in enumerate(cells):
        nb.cells.append(
            NotebookCell(index=i, cell_type=kind, source=source, execution_count=count)
        )
    return nb


def test_handler_checks_order_and_documentation() -> None:
    nb = _cells(
        *[(CellType.CODE, f"x{i} = {i}", count) for i, count in enumerate([2, 1, 3, 4])]
    )
    issues = NotebookHandler().analyze(nb)
    kinds = {i.issue_type.value for i in issues}
    assert "out_of_order" in kinds
    assert "no_markdown" in kinds


def _long(source_line: str, lines: int = 55) -> str:
    return "\n".join([source_line] * lines)


def test_refactor_refusals() -> None:
    cases = {
        "from m import *\n" + _long("x = 1"): "the cell has a star import",
        "global g\n" + _long("x = 1"): "the cell declares global or nonlocal names",
        "await job()\n" + _long("x = 1"): "the cell awaits at top level",
        _long("x = 1") + "\nreturn x": "the cell returns or yields at top level",
        "def broken(:\n" + _long("x = 1"): "the cell does not parse as Python",
    }
    for source, reason in cases.items():
        nb = _cells((CellType.CODE, "y = 0", None), (CellType.CODE, source, None))
        [proposal] = refactor.proposals(nb, analyze_dataflow(nb))
        assert proposal.reason == reason, source[:20]


def test_refactor_refuses_deleting_a_name_of_another_cell() -> None:
    nb = _cells(
        (CellType.CODE, "shared = 1", None),
        (CellType.CODE, "del shared\n" + _long("x = 1"), None),
    )
    [proposal] = refactor.proposals(nb, analyze_dataflow(nb))
    assert proposal.reason == "the cell deletes a name of another cell"


def test_refactor_skips_a_cell_of_another_language() -> None:
    nb = _cells((CellType.CODE, _long("let x = 1;"), None))
    nb.cells[0].metadata = {"language": "javascript"}
    assert refactor.proposals(nb, analyze_dataflow(nb)) == []


def test_function_names_from_headings() -> None:
    nb = _cells(
        (CellType.MARKDOWN, "# class", None),
        (CellType.CODE, _long("x = 1"), None),
    )
    taken = {"cell_1"}
    assert refactor._function_name(nb, 1, taken) == "cell_1_2"
    assert refactor._module_name(nb) == "nb_2024_sales_functions"


def test_an_extraction_returning_several_names(tmp_path: Path) -> None:
    body = "\n".join([*[f"a{i} = {i}" for i in range(50)], "total = 1", "count = 2"])
    nb = _cells(
        (CellType.CODE, body, None),
        (CellType.CODE, "print(total, count)", None),
    )
    path = tmp_path / "notebook.ipynb"
    path.write_text(
        json.dumps(
            {
                "cells": [
                    {
                        "cell_type": "code",
                        "source": c.source,
                        "metadata": {},
                        "outputs": [],
                    }
                    for c in nb.cells
                ],
                "metadata": {},
                "nbformat": 4,
            }
        ),
        encoding="utf-8",
    )
    nb.path = str(path)
    result = refactor.apply_refactor(path, nb, analyze_dataflow(nb), [0, 1, 7], False)
    data = json.loads(path.read_text(encoding="utf-8"))
    assert "total, count = cell_0()" in "".join(data["cells"][0]["source"])
    assert result["refused"] == [
        {"cellIndex": 1, "reason": "not a long Python cell"},
        {"cellIndex": 7, "reason": "not a long Python cell"},
    ]


def test_refactor_refuses_a_notebook_without_cells_or_a_linked_module(
    tmp_path: Path,
) -> None:
    path = tmp_path / "nb.ipynb"
    path.write_text('{"cells": null}', encoding="utf-8")
    nb = _cells((CellType.CODE, _long("x = 1"), None))
    with pytest.raises(ValueError, match="no cells"):
        refactor.apply_refactor(path, nb, analyze_dataflow(nb), [0], False)

    path.write_text(
        json.dumps({"cells": [{"cell_type": "code", "source": nb.cells[0].source}]}),
        encoding="utf-8",
    )
    nb.path = str(path)
    (tmp_path / "elsewhere.py").write_text("", encoding="utf-8")
    (tmp_path / "nb_functions.py").symlink_to(tmp_path / "elsewhere.py")
    with pytest.raises(ValueError, match="symbolic link"):
        refactor.apply_refactor(path, nb, analyze_dataflow(nb), [0], False)


def test_duplicates_ignore_short_windows() -> None:
    braces = "\n".join(["}"] * 6)
    nb = _cells((CellType.CODE, braces, None), (CellType.CODE, braces, None))
    assert refactor.duplicates(nb) == []


def test_history_skips_linked_folders_and_bad_lines(tmp_path: Path) -> None:
    (tmp_path / ".workpilot").mkdir()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    (tmp_path / ".workpilot" / "notebooks").symlink_to(elsewhere)
    history.record(tmp_path, "scan", notebooks=1)
    assert list(elsewhere.iterdir()) == []
    assert history.metrics(tmp_path) == []

    (tmp_path / ".workpilot" / "notebooks").unlink()
    history.record(tmp_path, "scan", notebooks=1)
    log = tmp_path / history.HISTORY
    with log.open("a", encoding="utf-8") as handle:
        handle.write("{broken\n")
        handle.write('["not", "a", "line"]\n')
    assert [m["notebooks"] for m in history.metrics(tmp_path)] == [1]


def test_text_notebook_ending_in_an_open_chunk_or_prose() -> None:
    cells, languages = formats._parse_chunks("intro\n```{r}\nx <- 1")
    assert cells[-1] == (CellType.CODE, "x <- 1", "r")
    assert languages == {"r"}
    cells, _ = formats._parse_chunks("```{python}\nx = 1\n```\nclosing words")
    assert cells[-1] == (CellType.MARKDOWN, "closing words", "")


def test_an_async_function_in_a_cell_is_not_a_top_level_await() -> None:
    # The await runs when `fetch` is called, not when the cell runs: the
    # cell used to be refused as "awaits at top level".
    source = "async def fetch():\n    return await job()\n" + _long("x = 1")
    nb = _cells((CellType.CODE, source, None), (CellType.CODE, "print(x)", None))
    [proposal] = refactor.proposals(nb, analyze_dataflow(nb))
    assert proposal.reason == ""


def test_global_inside_a_function_of_the_cell_is_still_refused() -> None:
    source = "def bump():\n    global hits\n    hits += 1\n" + _long("x = 1")
    nb = _cells((CellType.CODE, source, None))
    [proposal] = refactor.proposals(nb, analyze_dataflow(nb))
    assert proposal.reason == "the cell declares global or nonlocal names"
