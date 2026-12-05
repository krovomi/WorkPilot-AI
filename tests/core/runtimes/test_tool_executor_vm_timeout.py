"""A command that outlives its time in a microVM is ended inside the VM too."""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest
from core.runtimes.tool_executor import ToolExecutor


class _VmSandbox:
    """Isolated, and its commands run where the host cannot stop them alone."""

    isolated = True

    def __init__(self) -> None:
        self.stopped: list[list[str]] = []

    def wrap(self, argv, env, *, cwd=None):
        return [sys.executable, "-c", "import time; time.sleep(30)"], env

    def stop(self, argv):
        self.stopped.append(list(argv))

    def refused_hosts(self, since):
        return []


def test_the_vm_side_is_stopped_after_the_host_process(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LOCAL_COMMAND_TIMEOUT", "1")
    executor = ToolExecutor(str(tmp_path))
    sandbox = _VmSandbox()
    monkeypatch.setattr(executor, "session_sandbox", lambda: sandbox)

    with pytest.raises(RuntimeError, match="exceeded 1s"):
        asyncio.run(executor._run_command("ls"))

    assert sandbox.stopped == [[sys.executable, "-c", "import time; time.sleep(30)"]]
