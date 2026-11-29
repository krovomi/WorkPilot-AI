"""The Landlock ruleset a confined run asks the kernel for, against a recording libc.

The real kernel path is exercised by the server's confined runs
(tests/server_routes/test_operations.py); a process restricted for real cannot
report back what it asked, nor write its coverage, so the system calls are
answered here by a stand-in that records them.
"""

from __future__ import annotations

import ctypes
import os
import socket

import pytest
from foundation import landlock

pytestmark = pytest.mark.skipif(
    not hasattr(os, "O_PATH"), reason="Landlock rules open paths with O_PATH (Linux)"
)


class FakeLibc:
    def __init__(self, abi: int = 7, *, fail: str | None = None):
        self.abi = abi
        self.fail = fail
        self.rules: list[tuple[int, int]] = []
        self.ruleset_size: int | None = None
        self.scoped: int | None = None
        self.restricted = False
        self.no_new_privs = False

    def syscall(self, number, *args):
        if number == landlock._SYS_CREATE_RULESET:
            attr, size, flags = args
            if flags == landlock._CREATE_RULESET_VERSION:
                return -1 if self.fail == "version" else self.abi
            if self.fail == "create":
                return -1
            self.ruleset_size = size.value
            self.scoped = attr._obj.scoped
            return os.open(os.devnull, os.O_RDONLY)
        if number == landlock._SYS_ADD_RULE:
            if self.fail == "add":
                return -1
            beneath = args[2]._obj
            self.rules.append((beneath.allowed_access, beneath.parent_fd))
            return 0
        if number == landlock._SYS_RESTRICT_SELF:
            if self.fail == "restrict":
                return -1
            self.restricted = True
            return 0
        raise AssertionError(number)  # pragma: no cover - an unknown call is a bug

    def prctl(self, option, *_args):
        assert option == landlock._PR_SET_NO_NEW_PRIVS
        if self.fail == "prctl":
            return -1
        self.no_new_privs = True
        return 0


@pytest.fixture
def kernel(monkeypatch: pytest.MonkeyPatch):
    def install(libc: FakeLibc) -> FakeLibc:
        monkeypatch.setattr(landlock, "_libc", lambda: libc)
        monkeypatch.setattr(landlock, "is_linux", lambda: True)
        monkeypatch.setattr(ctypes, "get_errno", lambda: 1)
        return libc

    return install


def test_landlock_exists_only_on_linux(monkeypatch):
    monkeypatch.setattr(landlock, "is_linux", lambda: False)
    with pytest.raises(landlock.LandlockUnavailable, match="only on Linux"):
        landlock.abi_version()


def test_a_kernel_without_landlock(kernel):
    kernel(FakeLibc(fail="version"))
    with pytest.raises(landlock.LandlockUnavailable, match="not enabled"):
        landlock.abi_version()


@pytest.mark.parametrize(
    ("abi", "extra"),
    [
        (1, 0),
        (2, landlock.REFER),
        (3, landlock.REFER | landlock.TRUNCATE),
        (5, landlock.REFER | landlock.TRUNCATE | landlock.IOCTL_DEV),
    ],
)
def test_each_abi_handles_the_rights_it_knows(abi, extra):
    assert landlock.handled_rights(abi) == ((1 << 13) - 1) | extra


def test_rules_for_a_directory_a_file_and_a_missing_path(kernel, tmp_path):
    libc = kernel(FakeLibc(abi=7))
    clone = tmp_path / "clone"
    clone.mkdir()
    tool = tmp_path / "tool"
    tool.write_text("#!/bin/sh\n", encoding="utf-8")

    abi = landlock.restrict_self(
        [
            landlock.Rule(str(clone), "write"),
            landlock.Rule(str(tool)),
            landlock.Rule(str(tmp_path), "list"),
            landlock.Rule(str(tmp_path / "missing")),
        ]
    )

    handled = landlock.handled_rights(7)
    assert abi == 7
    assert [rights for rights, _fd in libc.rules] == [
        handled,
        landlock.READ & landlock.FILE_RIGHTS,
        landlock.READ_DIR,
    ]
    assert libc.no_new_privs and libc.restricted
    assert libc.scoped == landlock.SCOPE_ABSTRACT_UNIX_SOCKET | landlock.SCOPE_SIGNAL
    assert libc.ruleset_size == ctypes.sizeof(landlock._RulesetAttr)


def test_an_older_abi_sends_only_the_filesystem_part(kernel, tmp_path):
    libc = kernel(FakeLibc(abi=4))
    landlock.restrict_self([landlock.Rule(str(tmp_path))])
    assert libc.ruleset_size == 8
    assert libc.scoped == 0


def test_a_socket_is_not_a_place_to_grant(kernel, tmp_path):
    libc = kernel(FakeLibc())
    path = tmp_path / "s.sock"
    server = socket.socket(socket.AF_UNIX)
    try:
        server.bind(str(path))
        landlock.restrict_self([landlock.Rule(str(path), "write")])
    finally:
        server.close()
    assert libc.rules == []
    assert libc.restricted


@pytest.mark.parametrize(
    ("fail", "error", "match"),
    [
        ("create", landlock.LandlockUnavailable, "cannot create a ruleset"),
        ("add", OSError, "cannot add a rule"),
        ("prctl", OSError, "no_new_privs"),
        ("restrict", OSError, "cannot restrict this process"),
    ],
)
def test_a_ruleset_that_cannot_be_built_whole_raises(
    kernel, tmp_path, fail, error, match
):
    libc = kernel(FakeLibc(fail=fail))
    with pytest.raises(error, match=match):
        landlock.restrict_self([landlock.Rule(str(tmp_path))])
    assert not libc.restricted


def test_the_system_calls_go_to_the_c_library():
    assert hasattr(landlock._libc(), "syscall")
