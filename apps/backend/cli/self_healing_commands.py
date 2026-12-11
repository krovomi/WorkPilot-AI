"""
Self-Healing CLI Commands
==========================

CLI command handlers for the Self-Healing Codebase + Incident Responder.
"""

import asyncio
import subprocess
import sys
from pathlib import Path

from foundation.git_executable import safe_git_env


def handle_self_healing_command(
    project_dir: Path,
    mode: str,
    verbose: bool = False,
) -> None:
    """Handle self-healing CLI commands.

    Args:
        project_dir: The project directory.
        mode: One of 'cicd', 'proactive', 'dashboard'.
        verbose: Enable verbose output.
    """
    from runners.self_healing_runner import SelfHealingRunner

    runner = SelfHealingRunner(project_dir=project_dir)

    if mode == "cicd":
        # Get current commit and branch
        commit = _get_current_commit(project_dir)
        branch = _get_current_branch(project_dir)
        if not commit:
            print("❌ Could not determine current commit SHA")
            sys.exit(1)

        print(f"🔄 Running CI/CD healing for commit {commit[:7]} on {branch}...")
        success = asyncio.run(
            runner.run_cicd(
                commit_sha=commit,
                branch=branch,
            )
        )
        if not success:
            sys.exit(1)

    elif mode == "proactive":
        success = asyncio.run(runner.run_proactive())
        if not success:
            sys.exit(1)

    elif mode == "dashboard":
        # Synchronous: it reads the incident store, it awaits nothing.
        if not runner.run_dashboard():
            sys.exit(1)

    else:
        print(f"❌ Unknown self-healing mode: {mode}")
        print("   Valid modes: cicd, proactive, dashboard")
        sys.exit(1)


def _get_current_commit(project_dir: Path) -> str | None:
    """Get the current HEAD commit SHA."""
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(project_dir),
            capture_output=True,
            text=True,
            timeout=10,
            env=safe_git_env(),
        )
        return result.stdout.strip() if result.returncode == 0 else None
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return None


def _get_current_branch(project_dir: Path) -> str:
    """Get the current branch name."""
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=str(project_dir),
            capture_output=True,
            text=True,
            timeout=10,
            env=safe_git_env(),
        )
        return result.stdout.strip() if result.returncode == 0 else "main"
    except (subprocess.TimeoutExpired, FileNotFoundError):
        return "main"
