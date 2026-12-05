"""Finding programs and probing processes, on each OS the app ships for."""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from foundation import platform as fp


@pytest.fixture
def on(monkeypatch: pytest.MonkeyPatch):
    def set_os(name: str) -> None:
        monkeypatch.setattr(fp, "is_windows", lambda: name == "windows")
        monkeypatch.setattr(fp, "is_macos", lambda: name == "macos")

    return set_os


def test_homebrew_is_the_first_folder_that_exists(on, monkeypatch):
    on("macos")
    monkeypatch.setattr(fp.os.path, "exists", lambda p: p == fp.HOMEBREW_INTEL_PATH)
    assert fp.get_homebrew_path() == fp.HOMEBREW_INTEL_PATH


def test_windows_finds_a_program_by_its_extension_on_path(on, monkeypatch):
    on("windows")
    monkeypatch.setattr(
        fp.shutil, "which", lambda n: "C:/bin/npx.cmd" if n == "npx.cmd" else None
    )
    assert fp.find_executable("npx") == "C:/bin/npx.cmd"


def test_windows_finds_a_batch_file_in_a_known_folder(on, monkeypatch, tmp_path):
    on("windows")
    monkeypatch.setattr(fp.shutil, "which", lambda _n: None)
    monkeypatch.setattr(
        fp, "get_binary_directories", lambda: {"user": [], "system": []}
    )
    (tmp_path / "gradlew.bat").write_text("@echo off\n", encoding="utf-8")

    assert fp.find_executable("gradlew", [str(tmp_path)]) == os.path.join(
        str(tmp_path), "gradlew.bat"
    )


def test_the_shell_outside_windows(on):
    on("linux")
    assert fp.get_comspec_path() == "/bin/sh"


@pytest.fixture
def windows_split(on, monkeypatch):
    on("windows")
    monkeypatch.setattr(fp, "get_comspec_path", lambda: "cmd.exe")


def test_an_empty_windows_command_line(windows_split):
    assert fp.split_command("   ") == []


def test_a_windows_program_found_on_path(windows_split, monkeypatch, tmp_path):
    monkeypatch.setattr(
        fp.shutil, "which", lambda n: "C:/node/npx.cmd" if n == "npx.cmd" else None
    )

    argv = fp.split_command('npx "vite build"', cwd=tmp_path)

    assert argv[:4] == ["cmd.exe", "/d", "/s", "/c"]
    assert argv[4].startswith('"C:/node/npx.cmd" ')
    assert "vite build" in argv[4]


def test_a_program_found_nowhere_is_run_by_its_name(
    windows_split, monkeypatch, tmp_path
):
    monkeypatch.setattr(fp.shutil, "which", lambda _n: None)
    assert fp.split_command("tool --x", cwd=tmp_path) == ["tool", "--x"]
    assert fp.split_command("tool.exe", cwd=tmp_path) == ["tool.exe"]


def test_a_local_batch_file_wins(windows_split, monkeypatch, tmp_path):
    monkeypatch.setattr(fp.shutil, "which", lambda _n: None)
    (tmp_path / "gradlew.bat").write_text("@echo off\n", encoding="utf-8")
    argv = fp.split_command("gradlew assemble", cwd=tmp_path)
    assert str(Path(tmp_path, "gradlew.bat")) in argv[4]


@pytest.mark.parametrize(
    ("error", "running"),
    [
        (None, True),
        (ProcessLookupError(), False),
        (PermissionError(), True),
        (OSError(), False),
    ],
)
def test_probing_a_process_outside_windows(on, monkeypatch, error, running):
    on("linux")

    def kill(_pid, _sig):
        if error is not None:
            raise error

    monkeypatch.setattr(fp.os, "kill", kill)
    assert fp.pid_is_running(4242) is running


def test_windows_asks_the_windows_probe(on, monkeypatch):
    on("windows")
    monkeypatch.setattr(fp, "_windows_pid_is_running", lambda pid: pid == 7)
    assert fp.pid_is_running(7) is True
    assert fp.pid_is_running(0) is False


def test_a_cmd_wrapper_goes_to_popen_as_raw_text() -> None:
    wrapper = [
        "cmd.exe",
        "/d",
        "/s",
        "/c",
        '"C:\\Program Files\\deploy.cmd" --env "a b"',
    ]
    # list2cmdline would write \" around the script path: cmd.exe reads that literally.
    assert (
        fp.windows_command_line(wrapper)
        == 'cmd.exe /d /s /c ""C:\\Program Files\\deploy.cmd" --env "a b""'
    )


def test_any_other_command_stays_a_list() -> None:
    assert fp.windows_command_line(["git", "status"]) == ["git", "status"]
    assert fp.windows_command_line(["cmd.exe", "/c", "dir"]) == ["cmd.exe", "/c", "dir"]
