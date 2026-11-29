"""confined_run: the policy file read, the rules built, the command started
only once the restriction holds.

The real confinement on Linux is tests/backend/test_run_isolation.py; here
Landlock is a stand-in so every branch runs on every OS.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import foundation.landlock as landlock
import pytest

BACKEND = Path(__file__).resolve().parents[2] / "apps" / "backend"


@pytest.fixture
def mod():
    path = BACKEND / "runners" / "confined_run.py"
    spec = importlib.util.spec_from_file_location("confined_run_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def landlock_calls(monkeypatch):
    calls = {"restricted": [], "exec": []}
    monkeypatch.setattr(landlock, "abi_version", lambda: 4)
    monkeypatch.setattr(
        landlock, "restrict_self", lambda rules: calls["restricted"].append(rules)
    )
    return calls


def _policy(tmp_path: Path, policy: object) -> Path:
    path = tmp_path / "policy.json"
    path.write_text(json.dumps(policy), encoding="utf-8")
    return path


def test_the_probe_prints_the_abi(mod, landlock_calls, capsys) -> None:
    assert mod.main(["--probe"]) == 0
    assert capsys.readouterr().out.strip() == "4"


def test_the_probe_says_why_landlock_is_missing(mod, monkeypatch, capsys) -> None:
    def unavailable():
        raise landlock.LandlockUnavailable("kernel too old")

    monkeypatch.setattr(landlock, "abi_version", unavailable)
    assert mod.main(["--probe"]) == mod.EX_CONFIG
    assert "run isolation unavailable: kernel too old" in capsys.readouterr().err


def test_a_policy_and_a_command_are_required(mod, tmp_path) -> None:
    with pytest.raises(SystemExit) as exit_info:
        mod.main(["--policy", str(_policy(tmp_path, {}))])
    assert exit_info.value.code == 2


@pytest.mark.parametrize(
    "policy",
    [
        {"read_only": ["relative/path"], "read_write": []},
        {"read_only": [], "read_write": "not a list"},
        ["not", "an", "object"],
    ],
)
def test_an_unreadable_policy_starts_nothing(
    mod, tmp_path, landlock_calls, monkeypatch, capsys, policy
) -> None:
    monkeypatch.setattr(mod.os, "execv", lambda *a: landlock_calls["exec"].append(a))
    path = _policy(tmp_path, policy)
    assert mod.main(["--policy", str(path), "--", "/bin/true"]) == mod.EX_CONFIG
    assert "unreadable policy" in capsys.readouterr().err
    assert landlock_calls["exec"] == []


def test_the_command_starts_under_the_policy_rules(
    mod, tmp_path, landlock_calls, monkeypatch
) -> None:
    monkeypatch.setattr(mod.os, "execv", lambda *a: landlock_calls["exec"].append(a))
    root = tmp_path.resolve()
    path = _policy(
        tmp_path,
        {
            "read_only": [str(root / "code")],
            "read_write": [str(root / "clone")],
            "list_only": [str(root)],
        },
    )
    assert mod.main(["--policy", str(path), "--", "/usr/bin/env", "true"]) == 0
    (rules,) = landlock_calls["restricted"]
    assert [(r.path, r.access) for r in rules] == [
        (str(root / "code"), "read"),
        (str(root / "clone"), "write"),
        (str(root), "list"),
    ]
    assert landlock_calls["exec"] == [("/usr/bin/env", ["/usr/bin/env", "true"])]


def test_a_command_without_the_separator_also_starts(
    mod, tmp_path, landlock_calls, monkeypatch
) -> None:
    monkeypatch.setattr(mod.os, "execv", lambda *a: landlock_calls["exec"].append(a))
    path = _policy(tmp_path, {"read_only": [], "read_write": []})
    assert mod.main(["--policy", str(path), "/bin/true"]) == 0
    assert landlock_calls["exec"] == [("/bin/true", ["/bin/true"])]


@pytest.mark.parametrize(
    "error", [landlock.LandlockUnavailable("no ABI"), OSError("EPERM")]
)
def test_a_restriction_that_fails_starts_nothing(
    mod, tmp_path, monkeypatch, capsys, error
) -> None:
    started = []

    def refuse(rules):
        raise error

    monkeypatch.setattr(landlock, "restrict_self", refuse)
    monkeypatch.setattr(mod.os, "execv", lambda *a: started.append(a))
    path = _policy(tmp_path, {"read_only": [], "read_write": []})
    assert mod.main(["--policy", str(path), "--", "/bin/true"]) == mod.EX_CONFIG
    assert "run isolation unavailable" in capsys.readouterr().err
    assert started == []
