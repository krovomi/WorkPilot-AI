"""How the coder learns to build a .NET project on this machine."""

from __future__ import annotations

import subprocess
from pathlib import Path, PureWindowsPath

import pytest
from foundation import dotnet_tools

SDK_PROJECT = '<Project Sdk="Microsoft.NET.Sdk">\n</Project>\n'
LEGACY_PROJECT = (
    '<?xml version="1.0"?>\n<Project ToolsVersion="15.0" '
    'xmlns="http://schemas.microsoft.com/developer/msbuild/2003">\n'
    '  <ItemGroup><Reference Include="System.Data" /></ItemGroup>\n</Project>\n'
)
VENDOR_PROJECT = LEGACY_PROJECT.replace("System.Data", "EBP.BusinessFramework")
MSBUILD = r"C:\Program Files\Microsoft Visual Studio\2022\Community\MSBuild\Current\Bin\MSBuild.exe"


def _project(tmp_path: Path, text: str, name: str = "App/App.csproj") -> Path:
    path = tmp_path / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return tmp_path


@pytest.fixture
def machine(monkeypatch: pytest.MonkeyPatch):
    """A machine with nothing on it; tests add what they need."""
    state = {"windows": False, "which": None, "existing": set(), "run": {}}
    monkeypatch.setattr(dotnet_tools, "_is_windows", lambda: state["windows"])
    monkeypatch.setattr(dotnet_tools.shutil, "which", lambda name: state["which"])

    real_exists = Path.exists

    def exists(path: Path) -> bool:
        text = str(path)
        if text.startswith("C:"):
            return str(PureWindowsPath(text)) in state["existing"]
        return real_exists(path)

    monkeypatch.setattr(Path, "exists", exists)

    def run(cmd, **_kwargs):
        answer = state["run"].get(cmd[0])
        if isinstance(answer, BaseException):
            raise answer
        if answer is None:
            return subprocess.CompletedProcess(cmd, 1, stdout="", stderr="")
        return subprocess.CompletedProcess(cmd, 0, stdout=answer, stderr="")

    monkeypatch.setattr(dotnet_tools.subprocess, "run", run)
    return state


# ---------------------------------------------------------------------------
# What a project is
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("name", ["a/A.csproj", "b/B.vbproj", "c/C.fsproj", "S.sln"])
def test_any_dotnet_project_file_makes_a_dotnet_project(tmp_path, name):
    assert dotnet_tools.detect_dotnet_project(_project(tmp_path, SDK_PROJECT, name))


def test_a_folder_without_project_files_is_not_dotnet(tmp_path):
    (tmp_path / "main.py").write_text("print(1)\n", encoding="utf-8")
    assert not dotnet_tools.detect_dotnet_project(tmp_path)


def test_legacy_and_sdk_style_projects(tmp_path):
    assert not dotnet_tools.is_legacy_framework_project(_project(tmp_path, SDK_PROJECT))
    legacy = _project(tmp_path / "legacy", LEGACY_PROJECT, "L/L.vbproj")
    assert dotnet_tools.is_legacy_framework_project(legacy)


def test_an_unreadable_project_file_is_skipped(tmp_path):
    # A directory named like a project file cannot be read as text.
    (tmp_path / "Broken.csproj").mkdir()
    assert not dotnet_tools.is_legacy_framework_project(tmp_path)
    assert not dotnet_tools._references_ebp_assemblies(tmp_path)


# ---------------------------------------------------------------------------
# Which tools this machine has
# ---------------------------------------------------------------------------


def test_a_command_that_fails_or_cannot_start_yields_nothing(machine):
    machine["run"]["missing"] = FileNotFoundError("missing")
    machine["run"]["slow"] = subprocess.TimeoutExpired("slow", 5)
    assert dotnet_tools._run_silent(["missing"]) is None
    assert dotnet_tools._run_silent(["slow"]) is None
    assert dotnet_tools._run_silent(["refuses"]) is None
    machine["run"]["ok"] = "  out \n"
    assert dotnet_tools._run_silent(["ok"]) == "out"


def test_dotnet_on_the_path_wins(machine):
    machine["which"] = "/usr/bin/dotnet"
    assert dotnet_tools._find_dotnet() == "dotnet"


def test_dotnet_is_found_in_program_files_on_windows(machine):
    machine["windows"] = True
    machine["existing"].add(r"C:\Program Files (x86)\dotnet\dotnet.exe")
    assert dotnet_tools._find_dotnet() == r"C:\Program Files (x86)\dotnet\dotnet.exe"


def test_no_dotnet_anywhere(machine):
    machine["windows"] = True
    assert dotnet_tools._find_dotnet() is None


def test_vswhere_names_the_newest_msbuild(machine):
    vswhere = r"C:\Program Files\Microsoft Visual Studio\Installer\vswhere.exe"
    machine["existing"].add(vswhere)
    machine["run"][vswhere] = "C:\\old\\MSBuild.exe\n\nC:\\new\\MSBuild.exe\n"
    assert dotnet_tools._find_msbuild_via_vswhere() == "C:\\new\\MSBuild.exe"


@pytest.mark.parametrize("answer", [None, " \n "])
def test_vswhere_that_finds_nothing(machine, answer):
    vswhere = r"C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe"
    machine["existing"].add(vswhere)
    machine["run"][vswhere] = answer
    assert dotnet_tools._find_msbuild_via_vswhere() is None


def test_msbuild_at_a_known_visual_studio_path(machine):
    machine["existing"].add(MSBUILD)
    assert PureWindowsPath(dotnet_tools._find_msbuild_at_known_paths()) == (
        PureWindowsPath(MSBUILD)
    )
    machine["existing"].clear()
    assert dotnet_tools._find_msbuild_at_known_paths() is None


def test_build_info_on_linux_with_dotnet(machine):
    machine["which"] = "/usr/bin/dotnet"
    info = dotnet_tools.get_build_info()
    assert info.preferred_build_cmd == "dotnet build <project> -c Debug"
    assert info.preferred_msbuild_cmd == "dotnet build <project> -c Debug"
    assert info.msbuild_exe is None
    assert info.notes == ["dotnet CLI found: dotnet"]


def test_build_info_without_any_tool(machine):
    info = dotnet_tools.get_build_info()
    assert info.preferred_build_cmd == "dotnet build <project> -c Debug"
    assert info.preferred_msbuild_cmd == "dotnet build <project> -c Debug"
    assert "not found on PATH" in info.notes[0]


def test_build_info_on_windows_quotes_paths_with_spaces(machine, monkeypatch):
    machine["windows"] = True
    dotnet = r"C:\Program Files\dotnet\dotnet.exe"
    machine["existing"].add(dotnet)
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_via_vswhere", lambda: None)
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_at_known_paths", lambda: MSBUILD)

    info = dotnet_tools.get_build_info()

    assert info.preferred_build_cmd == f'"{dotnet}" build <project> -c Debug'
    assert info.preferred_msbuild_cmd == (
        f'"{MSBUILD}" <project> /p:Configuration=Debug /t:Build'
    )
    assert info.notes[0] == f"MSBuild found at known path: {MSBUILD}"


def test_build_info_on_windows_prefers_vswhere(machine, monkeypatch):
    machine["windows"] = True
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_via_vswhere", lambda: MSBUILD)
    info = dotnet_tools.get_build_info()
    assert info.notes[0] == f"MSBuild found via vswhere: {MSBUILD}"


def test_build_info_on_windows_without_msbuild(machine, monkeypatch):
    machine["windows"] = True
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_via_vswhere", lambda: None)
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_at_known_paths", lambda: None)
    assert "MSBuild.exe not found" in dotnet_tools.get_build_info().notes[0]


# ---------------------------------------------------------------------------
# The prompt section
# ---------------------------------------------------------------------------


def test_no_section_for_a_project_without_dotnet(tmp_path, machine):
    assert dotnet_tools.generate_dotnet_env_section(tmp_path) == ""


def test_an_sdk_project_on_linux(tmp_path, machine):
    machine["which"] = "/usr/bin/dotnet"
    section = dotnet_tools.generate_dotnet_env_section(_project(tmp_path, SDK_PROJECT))

    assert "Unix/macOS environment" in section
    assert "SDK-style .NET project" in section
    assert "dotnet restore" in section
    assert "--no-dependencies" in section
    assert "EBP" not in section


def test_a_legacy_project_on_windows_builds_with_msbuild(
    tmp_path, machine, monkeypatch
):
    machine["windows"] = True
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_via_vswhere", lambda: MSBUILD)
    section = dotnet_tools.generate_dotnet_env_section(
        _project(tmp_path, LEGACY_PROJECT)
    )

    assert "**Windows** environment" in section
    assert "legacy .NET Framework" in section
    assert f'"{MSBUILD}" <path\\to\\solution.sln> /t:Restore' in section
    assert f"**MSBuild path**: `{MSBUILD}`" in section
    assert "EBP" not in section


def test_an_sdk_project_on_windows_falls_back_to_msbuild(
    tmp_path, machine, monkeypatch
):
    machine["windows"] = True
    dotnet = r"C:\Program Files\dotnet\dotnet.exe"
    machine["existing"].add(dotnet)
    monkeypatch.setattr(dotnet_tools, "_find_msbuild_via_vswhere", lambda: MSBUILD)
    section = dotnet_tools.generate_dotnet_env_section(_project(tmp_path, SDK_PROJECT))

    assert f'"{dotnet}" restore' in section
    assert "**Fallback — MSBuild**" in section


def test_a_machine_without_dotnet_says_so(tmp_path, machine):
    section = dotnet_tools.generate_dotnet_env_section(_project(tmp_path, SDK_PROJECT))
    assert "dotnet CLI not found" in section


def test_the_vendor_assembly_warning_is_only_for_projects_that_use_them(
    tmp_path, machine
):
    machine["which"] = "/usr/bin/dotnet"
    section = dotnet_tools.generate_dotnet_env_section(
        _project(tmp_path, VENDOR_PROJECT)
    )

    assert "Pre-existing environment errors" in section
    assert "EBP.BusinessFramework" in section
