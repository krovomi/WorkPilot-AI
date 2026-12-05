"""safe_print: the backend keeps going when the app closes its output pipe."""

from __future__ import annotations

import errno
import sys

import pytest
from core import io_utils


class Stdout:
    def __init__(self, error: BaseException | None = None, close_fails=False):
        self.error = error
        self.close_fails = close_fails
        self.written: list[str] = []
        self.closed = False

    def write(self, text: str) -> int:
        if self.error is not None:
            raise self.error
        self.written.append(text)
        return len(text)

    def flush(self) -> None:
        pass

    def close(self) -> None:
        if self.close_fails:
            raise OSError("already gone")
        self.closed = True


@pytest.fixture(autouse=True)
def _fresh_pipe():
    io_utils.reset_pipe_state()
    yield
    io_utils.reset_pipe_state()


def test_a_message_is_printed(monkeypatch):
    out = Stdout()
    monkeypatch.setattr(sys, "stdout", out)
    io_utils.safe_print("hello")
    assert "".join(out.written) == "hello\n"
    assert not io_utils.is_pipe_broken()


@pytest.mark.parametrize(
    "error", [BrokenPipeError(), OSError(errno.EPIPE, "Broken pipe")]
)
@pytest.mark.parametrize("close_fails", [False, True])
def test_a_closed_pipe_stops_further_output(monkeypatch, error, close_fails):
    out = Stdout(error, close_fails=close_fails)
    monkeypatch.setattr(sys, "stdout", out)

    io_utils.safe_print("first")
    out.error = None
    io_utils.safe_print("second")

    assert io_utils.is_pipe_broken()
    assert out.written == []
    assert out.closed is not close_fails


def test_a_closed_stream_marks_the_pipe_broken(monkeypatch):
    monkeypatch.setattr(
        sys, "stdout", Stdout(ValueError("I/O operation on closed file."))
    )
    io_utils.safe_print("x")
    assert io_utils.is_pipe_broken()


@pytest.mark.parametrize(
    "error", [ValueError("something else"), OSError(errno.ENOSPC, "No space left")]
)
def test_other_errors_go_up(monkeypatch, error):
    monkeypatch.setattr(sys, "stdout", Stdout(error))
    with pytest.raises(type(error)):
        io_utils.safe_print("x")
    assert not io_utils.is_pipe_broken()
