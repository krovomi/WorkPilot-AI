"""Each runner the app launches by path masks secrets in its logs before it
does anything else, then hands over to its command line. Run here as a
script with ``--help``: the masking is installed, and the command line answers.
"""

from __future__ import annotations

import runpy
import sys
from pathlib import Path

import pytest

RUNNERS = Path(__file__).resolve().parents[2] / "apps" / "backend" / "runners"


@pytest.mark.parametrize(
    "runner",
    [
        "context_aware_snippets_runner",
        "cross_language_translation_runner",
        "oneshot_completion_runner",
        "prompt_optimizer_runner",
        "multi_repo_runner",
        "slash_command_runner",
        "smart_estimation_runner",
    ],
)
def test_a_runner_masks_secrets_then_answers_its_command_line(
    runner, monkeypatch, capsys
) -> None:
    import foundation.log_redaction as redaction

    installed: list[bool] = []
    monkeypatch.setattr(
        redaction, "install_global_redaction", lambda: installed.append(True)
    )
    monkeypatch.setattr(sys, "argv", [f"{runner}.py", "--help"])
    monkeypatch.setattr(sys, "path", list(sys.path))

    with pytest.raises(SystemExit) as ended:
        runpy.run_path(str(RUNNERS / f"{runner}.py"), run_name="__main__")

    assert ended.value.code == 0
    assert installed == [True]
    assert "usage:" in capsys.readouterr().out
