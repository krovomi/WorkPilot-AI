"""The mutation gate on a Microsoft.Testing.Platform suite and a bad base revision."""

from __future__ import annotations

import importlib
from pathlib import Path

import pytest
from mutation_gate import commands
from mutation_gate.sandbox import scratch_copy
from suite_runner.dotnet import DotnetPlan


@pytest.mark.parametrize(
    ("target", "option"),
    [("Shop.slnx", "--solution"), ("tests/Shop.Tests/Shop.Tests.csproj", "--project")],
)
def test_a_testing_platform_suite_names_its_target_by_kind(
    tmp_path: Path, monkeypatch, target, option
):
    monkeypatch.setattr(
        importlib.import_module("suite_runner.dotnet"),
        "dotnet_plan",
        lambda root: DotnetPlan(target=target, projects=(target,), mtp=True),
    )

    assert commands._dotnet_command(tmp_path) == ["dotnet", "test", option, target]


@pytest.mark.parametrize("revision", ["", "--output=/tmp/x"])
def test_a_revision_that_is_empty_or_an_option_is_refused(tmp_path: Path, revision):
    with pytest.raises(OSError, match="not a revision"):
        with scratch_copy(tmp_path, revision=revision):
            pass
