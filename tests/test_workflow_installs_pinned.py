"""A tool a workflow installs is installed at a named version.

The actions are pinned by SHA (`test_action_pins.py`), the lockfiles pin the
project's dependencies; what a `run:` step installs on top (`pip install X`,
`npm install -g X`) is the same supply chain, and the step runs with the
job's token and secrets. A bare name installs whatever the registry serves
that day.
"""

from __future__ import annotations

import re
import shlex
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GITHUB = ROOT / ".github"

_INSTALL = re.compile(
    r"(?:^|[\s;&|(])(?P<tool>pip3?|npm)\s+(?P<verb>install|i)\b(?P<args>[^\n#;&|]*)"
)

#: Installs left on a range, with their reason.
RANGE_ALLOWED = {
    # The combine step reads the shards' data files: it takes the coverage
    # version the shards installed from tests/requirements-test.txt.
    "coverage>=7.10",
}


def _workflow_files() -> list[Path]:
    return sorted(
        p
        for p in GITHUB.rglob("*")
        if p.suffix in {".yml", ".yaml"} and p.name != "dependabot.yml"
    )


def _packages(tool: str, args: str) -> list[str]:
    words = shlex.split(args.replace("\\\n", " "))
    if tool == "npm" and not ({"-g", "--global"} & set(words)):
        return []  # a project install: the lockfile pins it
    if tool.startswith("pip") and {"-r", "--requirement", "-e", "."} & set(words):
        return []
    return [w for w in words if not w.startswith("-")]


def _pinned(tool: str, package: str) -> bool:
    if package in RANGE_ALLOWED:
        return True
    if tool == "npm":
        name, _, version = package.rpartition("@")
        # A version read from a pinned file into a variable counts (Biome's,
        # read from apps/frontend/package.json by lint.yml).
        return bool(name) and bool(
            re.fullmatch(r"\d+\.\d+\.\d+|\$\{?[A-Z_]+\}?", version)
        )
    return bool(re.fullmatch(r"[A-Za-z0-9_.\-\[\]]+==[\w.]+", package))


def _unpinned() -> list[str]:
    found = []
    for path in _workflow_files():
        text = path.read_text(encoding="utf-8")
        for match in _INSTALL.finditer(text):
            tool = match.group("tool")
            for package in _packages(tool, match.group("args")):
                if not _pinned(tool, package):
                    found.append(f"{path.relative_to(ROOT)}: {tool} {package}")
    return found


def test_every_installed_tool_names_its_version():
    assert _unpinned() == []


def test_the_guard_sees_a_bare_install():
    assert not _pinned("npm", "@anthropic-ai/claude-code")
    assert not _pinned("npm", "pnpm")
    assert not _pinned("pip", "bandit")
    assert not _pinned("pip", "PyYAML>=6.0")
    assert _pinned("npm", "@anthropic-ai/claude-code@2.1.314")
    assert _pinned("pip", "ruff==0.15.7")
    assert _pinned("npm", "@biomejs/biome@${BIOME_VERSION}")
    assert _packages("npm", " ci") == []
    assert _packages("pip", " -r requirements.lock") == []
    assert _packages("pip", " --quiet PyYAML==6.0.4") == ["PyYAML==6.0.4"]
