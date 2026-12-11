"""Docker Sandboxes (``sbx``): one microVM per task worktree.

The third backend of the OS sandbox, after bubblewrap and Seatbelt, and the
only one on Windows. It is chosen only when the person turned it on
(Settings, Sandbox, ``agentSafety.sandbox.microvm.enabled``, off by default);
off, everything is the OS sandbox of before.

What runs in the VM, in this lot: the commands of the WorkPilot loop
(``run_command`` of `core/runtimes/tool_executor.py`), through ``sbx exec``.
The model calls stay in the backend, on the host: no credential enters the
VM. A CLI that runs its own commands keeps the OS sandbox.

- **Files**: the VM sees only what is mounted, at creation: the worktree, the
  spec directory, the git directory it commits into and the person's
  ``WORKPILOT_WRITE_ROOTS``. Inside those, the paths the OS sandbox holds
  read-only (git hooks and config, security configuration) are mounted again
  read-only over themselves, and the hidden ones (``.workpilot/.env``) are
  covered by an empty file or folder. The home directory, its credentials and
  the host's package caches are never mounted: the VM has its own.
- **Network**: the same allowlist as the OS sandbox. sbx gives every VM its
  global policy (a list of allowed hosts) and a deny rule always wins over an
  allow, so the VM is created closed (``--deny-network "**"``), each global
  host the task does not need is denied for that VM, the task's hosts are
  allowed for it (``sbx policy allow network --sandbox``), and only then is
  the ``**`` rule taken off (`_ensure_network`). A local endpoint
  (``127.0.0.1:11434``) is reached from inside as ``host.docker.internal``.
- **Stopping**: killing ``sbx exec`` on the host leaves the command running in
  the VM, so each command records its process group in the VM
  (`RUN_SCRIPT`) and `stop_run` ends that group.
- **Resources**: ``--memory`` and ``--cpus`` from the settings, or sized from
  the machine (`vm_resources`): sbx would otherwise take half the RAM per VM.
- **Privacy**: every ``sbx`` call runs with ``SBX_NO_TELEMETRY=1``.

One VM per worktree, named from its path (`vm_name`), reused by every session
of the task (planner, coder, QA) so what a session installs stays for the
next; removed with the worktree (`remove_vm`).
"""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import threading
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

from foundation.git_executable import safe_git_env
from foundation.platform import find_executable, is_linux, is_macos, is_windows
from security.child_env import env_without_credentials
from security.path_guard import WRITE_ROOTS_ENV_VAR, workpilot_scratch_dir

from .hosts import HostAllowlist, HostRule, _is_loopback
from .launch import ISOLATED, MISSING, REFUSED, UNAVAILABLE, UNSUPPORTED, SandboxStatus
from .policy import SandboxPolicy, _git_common_dir

logger = logging.getLogger(__name__)

BACKEND = "microvm"
NAME_PREFIX = "workpilot-"
TELEMETRY_ENV = {"SBX_NO_TELEMETRY": "1"}
#: The hostname a VM reaches the host's services by.
HOST_ALIAS = "host.docker.internal"

#: What the VM's own system and Docker engine install from, on top of the
#: allowlist every sandbox has (the package registries).
VM_HOSTS: tuple[str, ...] = (
    "registry-1.docker.io",
    "auth.docker.io",
    "production.cloudflare.docker.com",
    "deb.debian.org",
    "security.debian.org",
    "archive.ubuntu.com",
    "security.ubuntu.com",
    "ports.ubuntu.com",
)

#: The services sbx stores a key for (`sbx secret set <service>`), whose
#: requests its proxy signs; the VM only ever holds `SECRET_PLACEHOLDER`.
SBX_SERVICES = frozenset(
    {"anthropic", "openai", "google", "mistral", "groq", "openrouter", "xai", "github"}
)
SECRET_PLACEHOLDER = "proxy-managed"
_ENV_NAME = re.compile(r"^[A-Z][A-Z0-9_]*$")

#: Host variables a command inside the VM receives. The host's environment
#: holds the backend's keys: nothing else crosses.
FORWARDED_ENV: tuple[str, ...] = (
    "LANG",
    "LC_ALL",
    "TZ",
    "CI",
    "NO_COLOR",
    "FORCE_COLOR",
)

#: How a command starts in the VM: its own session (`setsid -w`, which waits
#: and passes the exit code on), whose id it writes to the file named by its
#: first argument, so `stop_run` can end the whole group.
RUN_SCRIPT = 'echo $$ > "$0"; exec "$@"'
_RUN_FILE = re.compile(r"^/tmp/workpilot-run-[0-9a-f]{16}\.pid$")
#: The VM's /bin/sh is dash, whose `kill` refuses `--`: the group is given as
#: its negative id alone.
_STOP_SCRIPT = (
    'p=$(cat "$0" 2>/dev/null) || exit 0; '
    'kill -TERM "-$p" 2>/dev/null; sleep 1; '
    'kill -0 "-$p" 2>/dev/null && kill -KILL "-$p" 2>/dev/null; rm -f "$0"; exit 0'
)
#: Every host. Created with a deny of it, a VM reaches nothing until its own
#: rules are in place.
ALL_HOSTS = "**"

#: Set by sbx itself in every VM (seen with sbx 0.54.1 and no ``github``
#: secret stored): emptied for each command WorkPilot runs there, which has
#: no use for a GitHub credential.
BLANKED_ENV: tuple[str, ...] = ("GH_TOKEN", "GITHUB_TOKEN")

_QUICK_TIMEOUT = 60
_CREATE_TIMEOUT = 900
_GIB = 1024**3


class MicrovmError(RuntimeError):
    """``sbx`` could not prepare the task's VM; the message says why."""


def _install_dirs() -> list[str]:
    """Where the sbx installers put it, for an app started before its PATH
    was updated (winget's per-user install, the machine-wide MSI)."""
    if not is_windows():
        return []
    dirs: list[str] = []
    for base in (os.environ.get("LOCALAPPDATA"), os.environ.get("ProgramFiles")):
        if base:
            root = Path(base) / "DockerSandboxes"
            dirs += [str(root / "bin"), str(root)]
    return dirs


def sbx_executable() -> str | None:
    return find_executable("sbx", _install_dirs()) or shutil.which("sbx")


def sbx_env(base: dict[str, str] | None = None) -> dict[str, str]:
    """The environment of an ``sbx`` process on the host: no credential.

    sbx signs in on its own (``sbx login``, its keys in the OS keychain), and
    what its environment holds may be passed into the VM.
    """
    return env_without_credentials(os.environ if base is None else base, TELEMETRY_ENV)


def _install_hint() -> str:
    if is_windows():
        return "install it with `winget install -h Docker.sbx`, then run `sbx login`"
    if is_macos():
        return "install it with `brew install docker/tap/sbx`, then run `sbx login`"
    return "install it (https://docs.docker.com/ai/sandboxes/install/), then run `sbx login`"


def _detail(result: subprocess.CompletedProcess) -> str:
    lines = (result.stderr or result.stdout or "").strip().splitlines()
    return (lines[-1] if lines else f"exit code {result.returncode}")[:300]


def run_sbx(
    args: list[str], *, timeout: float = _QUICK_TIMEOUT
) -> subprocess.CompletedProcess:
    """One ``sbx`` call, never prompting, without a shell."""
    sbx = sbx_executable()
    if not sbx:
        raise MicrovmError(
            "Docker Sandboxes (sbx) is not installed: " + _install_hint()
        )
    try:
        return subprocess.run(
            [sbx, "--no-input", *args],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
            env=sbx_env(),
            stdin=subprocess.DEVNULL,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise MicrovmError(f"sbx did not run: {error}") from error


@functools.lru_cache(maxsize=1)
def probe_microvm() -> SandboxStatus:
    """Whether ``sbx`` runs here and answers, found by running it.

    The VM itself is created for real by `ensure_vm`, the first time a task
    needs it: a refusal there (no Hypervisor Platform, not signed in) makes
    that session "unavailable" with sbx's own words, never "isolated".
    """
    if not (is_windows() or is_macos() or is_linux()):
        return SandboxStatus(
            UNAVAILABLE,
            BACKEND,
            "Docker Sandboxes has no build for this platform",
            UNSUPPORTED,
        )
    if not sbx_executable():
        return SandboxStatus(
            UNAVAILABLE,
            BACKEND,
            "Docker Sandboxes (sbx) is not installed: " + _install_hint(),
            MISSING,
        )
    for args in (["version"], ["ls", "--json"]):
        try:
            result = run_sbx(args)
        except MicrovmError as error:
            return SandboxStatus(UNAVAILABLE, BACKEND, str(error), REFUSED)
        if result.returncode != 0:
            return SandboxStatus(
                UNAVAILABLE,
                BACKEND,
                f"`sbx {' '.join(args)}` failed: {_detail(result)}",
                REFUSED,
            )
    return SandboxStatus(ISOLATED, BACKEND)


# ── Paths ────────────────────────────────────────────────────────────────


def vm_path(path: Path | str, *, windows: bool | None = None) -> str:
    """Where a host path is mounted inside the VM.

    The same path on macOS and Linux. A Windows path becomes
    ``/<drive>/…`` (``C:\\Repos\\app`` → ``/c/Repos/app``): where sbx 0.54
    mounts a workspace given without a target, and the task's worktree can
    have none ("primary workspace is mounted at its host path"). A UNC path,
    whose place sbx does not document, and a path sbx cannot take as a mount
    target (a ``:``) raise `MicrovmError`.
    """
    windows = is_windows() if windows is None else windows
    if not windows:
        text = PurePosixPath(str(path)).as_posix()
    else:
        win = PureWindowsPath(str(path))
        rest = [part for part in win.parts[1:] if part not in ("\\", "/")]
        drive = win.drive
        if drive.startswith(("\\\\", "//")):
            raise MicrovmError(
                f"a network path cannot be mounted in a Docker sandbox: {path}"
            )
        if drive.endswith(":") and len(drive) == 2:
            text = "/".join(["", drive[0].lower(), *rest])
        else:
            raise MicrovmError(f"not an absolute Windows path: {path}")
    if ":" in text or "\0" in text or not text.startswith("/") or text == "/":
        raise MicrovmError(f"this path cannot be mounted in a Docker sandbox: {path}")
    return text


def vm_name(worktree: Path | str) -> str:
    """The VM of a worktree: stable for the path, unique per worktree."""
    key = str(Path(worktree).resolve())
    if is_windows():
        key = key.lower()
    return NAME_PREFIX + hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]


@dataclass(frozen=True)
class Mount:
    """A workspace of ``sbx create``; no `target`: at its host path (`vm_path`)."""

    host: Path
    target: str | None = None
    read_only: bool = False

    @property
    def vm_target(self) -> str:
        return self.target if self.target is not None else vm_path(self.host)

    def spec(self) -> str:
        """``PATH[:TARGET][:ro]``, as ``sbx create`` takes a workspace."""
        if self.target is None:
            # sbx 0.54 refuses a target for the first (primary) workspace.
            return str(self.host)
        return f"{self.host}:{self.target}" + (":ro" if self.read_only else "")


def _inside(path: Path, roots: Iterable[Path]) -> bool:
    return any(path == root or path.is_relative_to(root) for root in roots)


def _worktree_gitdir(worktree: Path) -> Path | None:
    """The ``gitdir:`` a linked worktree's ``.git`` file names."""
    marker = worktree / ".git"
    if not marker.is_file():
        return None
    try:
        text = marker.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None
    if not text.startswith("gitdir:"):
        return None
    gitdir = Path(text[len("gitdir:") :].strip())
    return (gitdir if gitdir.is_absolute() else worktree / gitdir).resolve()


def _blank(kind: str) -> Path:
    """An empty folder or file that covers a hidden path inside a mount."""
    folder = workpilot_scratch_dir() / "sandbox-vm"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    if kind == "dir":
        path = folder / "empty-dir"
        path.mkdir(exist_ok=True, mode=0o700)
    else:
        path = folder / "empty-file"
        if not path.exists():
            path.write_text("", encoding="utf-8")
    return path


def _pointer_file(name: str, gitdir: Path) -> Path:
    """A ``.git`` file for the VM: the host's names a Windows path."""
    folder = workpilot_scratch_dir() / "sandbox-vm" / name
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = folder / "git-pointer"
    path.write_text(f"gitdir: {vm_path(gitdir)}\n", encoding="utf-8")
    return path


def vm_mounts(
    policy: SandboxPolicy, worktree: Path, spec_dir: Path | str | None
) -> list[Mount]:
    """What the task's VM mounts, the worktree first (its default directory)."""
    worktree = worktree.resolve()
    candidates: list[Path] = [worktree]
    if spec_dir:
        candidates.append(Path(spec_dir).resolve())
    git_dir = _git_common_dir(worktree)
    if git_dir is not None:
        candidates.append(git_dir.resolve())
    for entry in os.environ.get(WRITE_ROOTS_ENV_VAR, "").split(os.pathsep):
        if entry.strip():
            candidates.append(Path(entry.strip()).expanduser().resolve())
    roots: list[Path] = []
    for path in candidates:
        if path.is_dir() and not _inside(path, roots):
            roots = [r for r in roots if not r.is_relative_to(path)] + [path]
    # The worktree leads: `sbx exec` starts in the first workspace.
    roots.sort(key=lambda r: r != worktree)
    # The worktree without a target (sbx refuses one for it), the others
    # with an explicit one at the same place, so a Windows path is not read
    # as `PATH:TARGET` on its drive's colon.
    mounts = [
        Mount(root, None if root == worktree else vm_path(root)) for root in roots
    ]

    for path in policy.read_only:
        if _inside(path, roots) and path.exists():
            mounts.append(Mount(path, vm_path(path), read_only=True))
    for path in policy.hidden:
        if _inside(path, roots):
            mounts.append(Mount(_blank("dir"), vm_path(path), read_only=True))
    for path in policy.hidden_files:
        if _inside(path, roots):
            mounts.append(Mount(_blank("file"), vm_path(path), read_only=True))
    gitdir = _worktree_gitdir(worktree)
    if gitdir is not None and is_windows():
        pointer = _pointer_file(vm_name(worktree), gitdir)
        mounts.append(Mount(pointer, vm_path(worktree / ".git"), read_only=True))
    return mounts


# ── Network and resources ────────────────────────────────────────────────


def network_rules(allowlist: HostAllowlist) -> list[str]:
    """The allowlist as ``sbx policy allow network`` resources."""
    rules: list[str] = []
    extra = HostAllowlist.build(VM_HOSTS).rules
    for rule in (*allowlist.rules, *(r for r in extra if r not in allowlist.rules)):
        rules.extend(_rule_resources(rule))
    return list(dict.fromkeys(rules))


def _rule_resources(rule: HostRule) -> list[str]:
    if rule.port is not None:
        # A local endpoint: the host, as the VM reaches it.
        return [f"localhost:{rule.port}"] if _is_loopback(rule.host) else []
    host = ("*." if rule.wildcard else "") + rule.host
    return [f"{host}:443", f"{host}:80"]


@dataclass(frozen=True)
class VmResources:
    memory_gb: int
    cpus: int


def vm_resources(
    memory_gb: int = 0,
    cpus: int = 0,
    *,
    ram_total: int | None = None,
    ram_free: int | None = None,
    cores: int | None = None,
    builds: int = 0,
) -> VmResources:
    """The VM's size: the person's numbers, else a share of the machine.

    A share is what is free now split between this task and the builds
    already running (`test_placement.machine`), between 2 and 16 GiB, and
    half the cores, at least 2: sbx alone would give each VM half the RAM.
    """
    if memory_gb <= 0 or cpus <= 0:
        if ram_total is None or ram_free is None or cores is None:
            from test_placement.machine import sample

            machine = sample(cpu_interval=0.1)
            ram_total, ram_free = machine.ram_total, machine.ram_free
            cores, builds = machine.cores, machine.builds
    if memory_gb <= 0:
        share = (ram_free or 0) / max(1, builds + 1) / _GIB
        ceiling = max(2, int((ram_total or 0) * 0.75 / _GIB))
        memory_gb = int(min(max(share, 2), 16, ceiling))
    if cpus <= 0:
        cpus = max(2, (cores or 2) // 2)
    return VmResources(memory_gb=memory_gb, cpus=cpus)


# ── The VM ───────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class TaskVm:
    """A task's VM, as created; `exec_argv` turns a command into one inside."""

    name: str
    mounts: tuple[Mount, ...]
    resources: VmResources
    network: tuple[str, ...]
    worktree: Path
    _mounted: tuple[Path, ...] = field(default=(), compare=False)

    def fingerprint(self) -> str:
        """What a VM is created with and cannot change after.

        Not its size: sized from the free memory of the moment, it would
        differ from one session to the next and recreate the VM each time.
        Nor its network: rules are added to a running VM (`ensure_vm`), so
        an agent CLI's hosts join the loop's without a new VM.
        """
        data = {"mounts": [m.spec() for m in self.mounts]}
        return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()

    def target_of(self, path: Path | str) -> str:
        """`path` as the VM sees it; the worktree for a path outside the mounts."""
        resolved = Path(path).resolve()
        for mount in self.mounts:
            if not mount.read_only and (
                resolved == mount.host or resolved.is_relative_to(mount.host)
            ):
                return vm_path(resolved)
        return vm_path(self.worktree)

    def exec_argv(
        self,
        command: list[str],
        env: dict[str, str],
        cwd: Path | str | None,
        *,
        stdin: bool = False,
        vm_env: dict[str, str] | None = None,
    ) -> list[str]:
        """``sbx exec`` of `command`; `stdin` for a command that reads it.

        Without `stdin`, the caller gives the process no stdin (DEVNULL): sbx
        waits on an open pipe that the command never reads. `vm_env`: values
        set inside the VM by WorkPilot itself (a key's placeholder, never a
        key), on top of the few host variables of `FORWARDED_ENV`.
        """
        argv = [sbx_executable() or "sbx", "--no-input", "exec"]
        if stdin:
            argv.append("-i")
        argv += ["-w", self.target_of(cwd or self.worktree)]
        for name in FORWARDED_ENV:
            if env.get(name):
                argv += ["-e", f"{name}={env[name]}"]
        for name in BLANKED_ENV:
            argv += ["-e", f"{name}="]
        for name, value in (vm_env or {}).items():
            if (
                not _ENV_NAME.match(name)
                or name in BLANKED_ENV
                or "\0" in value
                or "\n" in value
            ):
                raise MicrovmError(f"not a variable for the microVM: {name}")
            argv += ["-e", f"{name}={value}"]
        run_file = f"/tmp/workpilot-run-{secrets.token_hex(8)}.pid"
        return [
            *argv,
            self.name,
            "setsid",
            "-w",
            "sh",
            "-c",
            RUN_SCRIPT,
            run_file,
            *command,
        ]

    def stop_argv(self, argv: list[str]) -> list[str] | None:
        """The ``sbx exec`` that ends the command `argv` started, if it did."""
        run_file = run_file_of(argv)
        if run_file is None:
            return None
        return [
            sbx_executable() or "sbx",
            "--no-input",
            "exec",
            self.name,
            "sh",
            "-c",
            _STOP_SCRIPT,
            run_file,
        ]


def run_file_of(argv: list[str]) -> str | None:
    """The run file of an `exec_argv` command line, None for any other."""
    for index, part in enumerate(argv[:-1]):
        if part == RUN_SCRIPT and _RUN_FILE.match(argv[index + 1]):
            return argv[index + 1]
    return None


def stop_run(vm: TaskVm, argv: list[str]) -> None:
    """End, inside the VM, what `argv` started there (and its children).

    The host's ``sbx exec`` stopping does not stop it. Best effort: a VM
    already gone or a command already done is not an error.
    """
    stop = vm.stop_argv(argv)
    if stop is None:
        return
    try:
        subprocess.run(
            stop,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=sbx_env(),
            timeout=_QUICK_TIMEOUT,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        logger.info("[microvm] stopping a command in %s: %s", vm.name, error)


def _state_file(name: str) -> Path:
    folder = workpilot_scratch_dir() / "sandbox-vm" / name
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    return folder / "vm.json"


def existing_vms() -> set[str]:
    result = run_sbx(["ls", "--json"])
    if result.returncode != 0:
        raise MicrovmError(f"`sbx ls` failed: {_detail(result)}")
    try:
        data = json.loads(result.stdout or "[]")
    except ValueError as error:
        raise MicrovmError(f"`sbx ls --json` was not JSON: {error}") from error
    if isinstance(data, dict):  # sbx before 0.48: {"sandboxes": [...]}
        data = data.get("sandboxes", [])
    return {
        str(item.get("name"))
        for item in data
        if isinstance(item, dict) and item.get("name")
    }


def _check(result: subprocess.CompletedProcess, what: str) -> None:
    if result.returncode != 0:
        detail = _detail(result)
        if "not authenticated" in detail.lower() or "login" in detail.lower():
            detail += " (sign in with `sbx login`)"
        raise MicrovmError(f"{what} failed: {detail}")


def task_vm(
    policy: SandboxPolicy,
    worktree: Path | str,
    spec_dir: Path | str | None = None,
    *,
    memory_gb: int = 0,
    cpus: int = 0,
) -> TaskVm:
    """The VM a task needs, not yet created (`ensure_vm`)."""
    worktree = Path(worktree).resolve()
    mounts = tuple(vm_mounts(policy, worktree, spec_dir))
    return TaskVm(
        name=vm_name(worktree),
        mounts=mounts,
        resources=vm_resources(memory_gb, cpus),
        network=tuple(network_rules(policy.allowlist)),
        worktree=worktree,
    )


_locks: dict[str, threading.Lock] = {}
_locks_mutex = threading.Lock()


def ensure_vm(vm: TaskVm) -> bool:
    """Create the VM unless the same one exists. True when it was created.

    A VM created for other mounts or another allowlist is removed and created
    again: its configuration is fixed at creation. The sessions of a task
    (subagents included) share one backend process: they wait for each other.
    """
    with _locks_mutex:
        lock = _locks.setdefault(vm.name, threading.Lock())
    with lock:
        return _ensure_vm(vm)


def _read_state(name: str) -> dict:
    try:
        data = json.loads(_state_file(name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_state(name: str, data: dict) -> None:
    _state_file(name).write_text(json.dumps(data, sort_keys=True), encoding="utf-8")


def _ensure_vm(vm: TaskVm) -> bool:
    fingerprint = vm.fingerprint()
    state: dict[str, Any] = _read_state(vm.name)
    created = False
    present = vm.name in existing_vms()
    if not present or state.get("fingerprint") != fingerprint:
        _create(vm, present=present)
        state = {"fingerprint": fingerprint, "worktree": str(vm.worktree)}
        created = True
    changed = _ensure_network(vm, state)
    if created:
        # Closed until here: its own rules are in place.
        _check(run_sbx(_rm_rule(vm.name, ALL_HOSTS)), "`sbx policy rm network` of `**`")
    if created or changed:
        _write_state(vm.name, state)
    return created


def _rm_rule(name: str, resource: str) -> list[str]:
    return [
        "policy",
        "rm",
        "network",
        "--force",
        "--sandbox",
        name,
        "--resource",
        resource,
    ]


def _ensure_network(vm: TaskVm, state: dict[str, Any]) -> bool:
    """The VM's rules: sbx's global hosts denied, the task's allowed.

    A global rule that covers one of the task's hosts (``**.docker.com`` for
    ``registry-1.docker.io``) stays open: a deny would win over the allow.
    Allow rules only grow (the VM never holds a key: the sbx proxy adds it);
    a deny is lifted when the task comes to need what it covered.
    """
    wanted = [
        resource
        for resource in global_allowed()
        if not any(_overlaps(resource, ours) for ours in vm.network)
    ]
    denied = [r for r in state.get("denied") or () if isinstance(r, str)]
    add = [r for r in wanted if r not in denied]
    if add:
        _check(
            run_sbx(["policy", "deny", "network", "--sandbox", vm.name, ",".join(add)]),
            "`sbx policy deny network`",
        )
    lifted = [r for r in denied if r not in wanted]
    for resource in lifted:
        _check(run_sbx(_rm_rule(vm.name, resource)), "`sbx policy rm network`")
    applied = [r for r in state.get("network") or () if isinstance(r, str)]
    missing = [rule for rule in vm.network if rule not in applied]
    if missing:
        _check(
            run_sbx(
                ["policy", "allow", "network", "--sandbox", vm.name, ",".join(missing)]
            ),
            "`sbx policy allow network`",
        )
    state["denied"] = wanted
    state["network"] = applied + missing
    return bool(add or lifted or missing)


def global_allowed() -> list[str]:
    """The hosts sbx's global policy allows every VM (`sbx policy ls`).

    Raises `MicrovmError` when they cannot be read, or when the policy allows
    every host: the VM could not then be held to the task's allowlist.
    """
    result = run_sbx(
        ["policy", "ls", "--json", "--type", "network", "--decision", "allow"]
    )
    _check(result, "`sbx policy ls`")
    try:
        data = json.loads(result.stdout or "")
    except ValueError as error:
        raise MicrovmError("`sbx policy ls` did not answer in JSON") from error
    rules = data.get("rules", []) if isinstance(data, dict) else data
    resources: list[str] = []
    for rule in rules if isinstance(rules, list) else ():
        if not isinstance(rule, dict) or rule.get("scope", "global") != "global":
            continue
        listed = rule.get("resources")
        if not isinstance(listed, list):
            listed = [rule.get("resource")]
        resources += [r for r in listed if isinstance(r, str) and r]
    if any(_split(r)[0] == ALL_HOSTS for r in resources):
        raise MicrovmError(
            "sbx's global policy allows every host: the microVM cannot hold "
            "the task's allowlist (`sbx policy` sets it back to balanced)"
        )
    return list(dict.fromkeys(resources))


def _split(resource: str) -> tuple[str, str | None]:
    host, _, port = resource.lower().rpartition(":")
    if not host or not port.isdigit():
        return resource.lower(), None
    return host, port


def _covers(pattern: str, host: str) -> bool:
    """sbx's patterns: ``**`` any host, ``**.x`` and ``*.x`` x and below."""
    if pattern == ALL_HOSTS:
        return True
    for prefix in ("**.", "*."):
        if pattern.startswith(prefix):
            base = pattern[len(prefix) :]
            bare = host.removeprefix("**.").removeprefix("*.")
            return bare == base or bare.endswith("." + base)
    return pattern == host


def _overlaps(first: str, second: str) -> bool:
    """Whether two rules can match the same host and port."""
    (a, a_port), (b, b_port) = _split(first), _split(second)
    if a_port and b_port and a_port != b_port:
        return False
    return _covers(a, b) or _covers(b, a)


def _create(vm: TaskVm, *, present: bool) -> None:
    if present:
        logger.info("[microvm] %s changed: created again", vm.name)
        _check(run_sbx(["rm", "--force", vm.name]), f"`sbx rm {vm.name}`")
    primary, *others = vm.mounts
    args = [
        "create",
        "shell",
        primary.spec(),
        *(m.spec() for m in others),
        "--name",
        vm.name,
        "--memory",
        f"{vm.resources.memory_gb}g",
        "--cpus",
        str(vm.resources.cpus),
        "--deny-network",
        ALL_HOSTS,
        "--no-progress",
    ]
    _check(run_sbx(args, timeout=_CREATE_TIMEOUT), "`sbx create`")
    _prepare_git(vm)


def ensure_tool(vm: TaskVm, command: str, install: str) -> None:
    """Put an agent CLI in the VM once: `install` unless `command` is there.

    Both come from ``capabilities/providers.yaml`` (`MicrovmSpec`), never
    from a repository or a model. Raises `MicrovmError` when it fails.
    """
    with _locks_mutex:
        lock = _locks.setdefault(vm.name, threading.Lock())
    with lock:
        state = _read_state(vm.name)
        tools = [t for t in state.get("tools") or () if isinstance(t, str)]
        if command in tools:
            return
        script = f"command -v {command} >/dev/null 2>&1 || {{ {install}; }}"
        result = run_sbx(["exec", vm.name, "sh", "-c", script], timeout=_CREATE_TIMEOUT)
        _check(result, f"installing {command} in the microVM")
        state["tools"] = [*tools, command]
        _write_state(vm.name, state)


def secret_services() -> frozenset[str]:
    """The services sbx holds a key for (`sbx secret ls`): names, never keys.

    Read from JSON when sbx gives it, else from the words of its table; an
    error reads as none, so the CLI stays on the host.
    """
    result = run_sbx(["secret", "ls", "--json"])
    if result.returncode != 0:
        result = run_sbx(["secret", "ls"])
    if result.returncode != 0:
        logger.info("[microvm] `sbx secret ls`: %s", _detail(result))
        return frozenset()
    text = result.stdout or ""
    try:
        data = json.loads(text)
    except ValueError:
        words = set(re.findall(r"[a-z]+", text.lower()))
        return frozenset(words & SBX_SERVICES)
    if isinstance(data, dict):
        data = data.get("secrets", [])
    names: set[str] = set()
    for entry in data if isinstance(data, list) else ():
        if isinstance(entry, str):
            names.add(entry.lower())
        elif isinstance(entry, dict) and entry.get("type", "service") == "service":
            for key in ("service", "name", "id"):
                value = entry.get(key)
                if isinstance(value, str):
                    names.add(value.lower())
    return frozenset(names & SBX_SERVICES)


def _host_git(worktree: Path, key: str) -> str | None:
    git = find_executable("git") or shutil.which("git")
    if not git:
        return None
    try:
        result = subprocess.run(
            [git, "-C", str(worktree), "config", "--get", key],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            env=safe_git_env(),
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    value = result.stdout.strip()
    return value if result.returncode == 0 and value else None


def _prepare_git(vm: TaskVm) -> None:
    """Git inside the VM reads the worktree as the host does.

    The mounted files belong to another user there (git would call them
    "dubious"), and line endings follow the host's ``core.autocrlf``: written
    in the VM's own global configuration, never in the repository's.
    """
    settings = [("safe.directory", "*")]
    for key in ("core.autocrlf", "core.eol"):
        value = _host_git(vm.worktree, key)
        if value:
            settings.append((key, value))
    for key, value in settings:
        verb = "--add" if key == "safe.directory" else "--replace-all"
        result = run_sbx(
            ["exec", vm.name, "git", "config", "--global", verb, key, value]
        )
        if result.returncode != 0:
            logger.warning(
                "[microvm] git config %s in %s: %s", key, vm.name, _detail(result)
            )


def remove_vm(worktree: Path | str) -> bool:
    """Remove a worktree's VM and its state; True when one was removed."""
    name = vm_name(worktree)
    if name not in existing_vms():
        shutil.rmtree(workpilot_scratch_dir() / "sandbox-vm" / name, ignore_errors=True)
        return False
    _check(run_sbx(["rm", "--force", name]), f"`sbx rm {name}`")
    shutil.rmtree(workpilot_scratch_dir() / "sandbox-vm" / name, ignore_errors=True)
    return True


def blocked_hosts(name: str) -> dict[str, int]:
    """What the VM's proxy refused so far: ``{host: requests}``.

    Read from ``sbx policy log --json``; a failure reads as nothing refused.
    """
    try:
        result = run_sbx(["policy", "log", name, "--json", "--type", "network"])
    except MicrovmError:
        return {}
    if result.returncode != 0:
        return {}
    try:
        data = json.loads(result.stdout or "{}")
    except ValueError:
        return {}
    blocked = data.get("blocked", []) if isinstance(data, dict) else []
    counts: dict[str, int] = {}
    for entry in blocked if isinstance(blocked, list) else []:
        if not isinstance(entry, dict):
            continue
        host = entry.get("host") or entry.get("resource") or entry.get("destination")
        if not isinstance(host, str) or not host:
            continue
        count = entry.get("count", entry.get("requests", 1))
        counts[host] = counts.get(host, 0) + (count if isinstance(count, int) else 1)
    return counts
