"""Git, run by the server itself in a project's clone.

A server project's clone is written by its runs: an agent, the project's own
build and test scripts, whatever they start. Git reads its settings from
inside that clone (``.git/config``, a workspace's ``.git`` file and the
``commondir`` it names), and several settings make git start a program. So
before the server runs git there itself (to fetch, to list a card's
changes, to read a workspace for the execution waves or build comparison),
the clone's own settings are read, without running anything, and held to
what a clone needs; anything else stops the read, with a reason for the
operator. Each such git also starts with hooks off, no file system monitor
and network transports limited to the ones a project may be cloned from.

The runs keep their own git as it is: this is only the server's.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Mapping
from pathlib import Path

logger = logging.getLogger(__name__)


class CloneGitRefused(RuntimeError):
    """The clone's git layout or settings are not ones the server runs git on."""


#: Settings a clone, its workspaces and its branches write, and that start
#: nothing. Section and key in lower case, as git lists them.
_PLAIN_KEYS = frozenset(
    {
        "core.repositoryformatversion",
        "core.filemode",
        "core.bare",
        "core.logallrefupdates",
        "core.ignorecase",
        "core.precomposeunicode",
        "core.symlinks",
        "core.autocrlf",
        "core.eol",
        "core.safecrlf",
        "core.longpaths",
        "core.checkstat",
        "core.trustctime",
        "core.untrackedcache",
        "core.splitindex",
        "core.commitgraph",
        "core.multipackindex",
        # Written by hook managers (husky, pre-commit) when a run installs
        # the project's dependencies; overridden by HARDENED_SETTINGS.
        "core.hookspath",
        "core.fsmonitor",
        "extensions.objectformat",
        "extensions.refstorage",
        "user.name",
        "user.email",
        "init.defaultbranch",
        "push.default",
        "push.autosetupremote",
        "pull.rebase",
        "pull.ff",
        "fetch.prune",
        "fetch.prunetags",
        "fetch.writecommitgraph",
        "rerere.enabled",
        "merge.conflictstyle",
        "diff.renames",
        "diff.algorithm",
        "gc.auto",
        "gc.autodetach",
        "index.version",
        "index.threads",
        "maintenance.auto",
        "maintenance.strategy",
        "lfs.repositoryformatversion",
        "worktree.guessremote",
    }
)
#: Whole sections with no setting that starts anything.
_PLAIN_SECTIONS = frozenset({"advice", "color", "column", "status"})
#: ``<section>.<name>.<key>`` settings, by section.
_NAMED_KEYS: dict[str, frozenset[str]] = {
    "remote": frozenset(
        {"url", "pushurl", "fetch", "push", "tagopt", "prune", "mirror"}
    ),
    "branch": frozenset(
        {"remote", "pushremote", "merge", "rebase", "description", "vscode-merge-base"}
    ),
    "submodule": frozenset({"url", "active", "branch"}),
}
#: Settings whose value is an address git connects to.
_ADDRESS_KEYS = frozenset({"url", "pushurl"})
_ADDRESS = re.compile(r"^(https://|http://|ssh://|git@)[^\s]+$")
_MAX_CONFIG_BYTES = 256_000

#: The settings each server git starts with, ahead of the clone's own: no
#: hook, no file system monitor, and only the transports a project is cloned
#: from (``services/repos.py``), so a remote cannot name a local path or a
#: command.
HARDENED_SETTINGS: tuple[tuple[str, str], ...] = (
    ("core.hooksPath", os.devnull),
    ("core.fsmonitor", "false"),
    ("protocol.allow", "never"),
    ("protocol.https.allow", "always"),
    ("protocol.http.allow", "always"),
    ("protocol.ssh.allow", "always"),
)


#: Variables that would point git at another repository than the folder it
#: runs in.
_LOCATION_ENV = (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
)


def hardened_env(base: Mapping[str, str] | None = None) -> dict[str, str]:
    """``base`` (this process's environment by default, without the variables
    that relocate a repository) with :data:`HARDENED_SETTINGS` given as
    command-line settings (``GIT_CONFIG_COUNT``), which win over the clone's
    own."""
    env = dict(base if base is not None else os.environ)
    if base is None:
        for name in _LOCATION_ENV:
            env.pop(name, None)
    try:
        count = int(env.get("GIT_CONFIG_COUNT", "0"))
    except ValueError:
        count = 0
    for key, value in HARDENED_SETTINGS:
        env[f"GIT_CONFIG_KEY_{count}"] = key
        env[f"GIT_CONFIG_VALUE_{count}"] = value
        count += 1
    env["GIT_CONFIG_COUNT"] = str(count)
    env["GIT_TERMINAL_PROMPT"] = "0"
    return env


def _real(path: Path | str) -> Path:
    return Path(os.path.realpath(path))


def _inside(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def _repository_of(path: Path) -> Path:
    """The nearest folder at or above ``path`` that holds a ``.git``."""
    for candidate in (path, *path.parents):
        if os.path.lexists(candidate / ".git"):
            return candidate
    raise CloneGitRefused("not inside a git repository")


def _common_dir(path: Path) -> Path:
    """The ``.git`` folder whose settings git reads for ``path``.

    A clone's own ``.git`` folder, or for a workspace (a git worktree) the
    folder its ``.git`` file and that worktree's ``commondir`` lead to,
    which must be the clone's above it.
    """
    top = _repository_of(path)
    dot_git = top / ".git"
    if dot_git.is_symlink():
        raise CloneGitRefused(".git is a link")
    if dot_git.is_dir():
        return _real(dot_git)
    pointer = _read(dot_git)
    if not pointer.startswith("gitdir:"):
        raise CloneGitRefused(".git names no git folder")
    gitdir = _real(top / pointer[len("gitdir:") :].strip())
    common_dir = _real(gitdir / _read(gitdir / "commondir"))
    if (
        common_dir.name != ".git"
        or gitdir.parent != common_dir / "worktrees"
        or not _inside(_real(top), common_dir.parent)
    ):
        raise CloneGitRefused("the workspace's git folder is not its clone's")
    return common_dir


def _read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError as exc:
        raise CloneGitRefused(f"{path.name} cannot be read") from exc


def _settings_of(config: Path) -> list[tuple[str, str | None]]:
    """``(name, value)`` of each setting in ``config``, read by git without
    following includes, outside any repository."""
    if config.is_symlink():
        raise CloneGitRefused("the git settings file is a link")
    if not config.exists():
        return []
    if config.stat().st_size > _MAX_CONFIG_BYTES:
        raise CloneGitRefused("the git settings file is too large")
    outside = tempfile.gettempdir()
    env = hardened_env()
    env["GIT_CONFIG_NOSYSTEM"] = "1"
    env["GIT_CEILING_DIRECTORIES"] = str(Path(outside).parent)
    try:
        listed = subprocess.run(
            [
                shutil.which("git") or "git",
                "config",
                "--no-includes",
                "--file",
                str(config),
                "--list",
                "-z",
            ],
            cwd=outside,
            capture_output=True,
            env=env,
            timeout=10,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise CloneGitRefused("the git settings could not be read") from exc
    if listed.returncode != 0:
        raise CloneGitRefused("the git settings could not be read")
    settings: list[tuple[str, str | None]] = []
    for entry in listed.stdout.decode("utf-8", errors="replace").split("\0"):
        if not entry:
            continue
        name, newline, value = entry.partition("\n")
        settings.append((name, value if newline else None))
    return settings


def refusal_of(name: str, value: str | None) -> str | None:
    """Why the server runs no git with this setting in a clone, or None."""
    section, _, rest = name.partition(".")
    section = section.lower()
    if not rest:
        return f"unreadable setting {name!r}"
    if "." not in rest:
        key = f"{section}.{rest.lower()}"
        if key in _PLAIN_KEYS or section in _PLAIN_SECTIONS:
            return None
        return f"setting {key!r}"
    key = rest.rsplit(".", 1)[1].lower()
    allowed = _NAMED_KEYS.get(section)
    if allowed is None or key not in allowed:
        if section in _PLAIN_SECTIONS:
            return None
        return f"setting {section}.*.{key!r}"
    if key in _ADDRESS_KEYS and not _ADDRESS.match((value or "").strip()):
        return f"address of {section}.*.{key}"
    return None


def check_clone_git(path: Path | str) -> None:
    """Raise :class:`CloneGitRefused` unless the server may run git at ``path``
    (a clone or one of its workspaces)."""
    common_dir = _common_dir(_real(path))
    for borrowed in ("alternates", "http-alternates"):
        if os.path.lexists(common_dir / "objects" / "info" / borrowed):
            raise CloneGitRefused("the clone borrows objects from another folder")
    for name, value in _settings_of(common_dir / "config"):
        reason = refusal_of(name, value)
        if reason is not None:
            raise CloneGitRefused(f"the clone's git settings hold a {reason}")


def clone_git_refusal(path: Path | str) -> str | None:
    """:func:`check_clone_git` as a reason, logged, or None when git may run."""
    try:
        check_clone_git(path)
    except CloneGitRefused as exc:
        logger.warning("Not running git in %s: %s", path, exc)
        return str(exc)
    return None


def server_clone_refusal(path: Path | str) -> str | None:
    """:func:`clone_git_refusal` on a server; None on the desktop, where the
    project is the person's own and its git settings theirs."""
    from server.config import get_settings

    if not get_settings().server_mode:
        return None
    return clone_git_refusal(path)


__all__ = [
    "HARDENED_SETTINGS",
    "CloneGitRefused",
    "check_clone_git",
    "clone_git_refusal",
    "hardened_env",
    "refusal_of",
    "server_clone_refusal",
]
