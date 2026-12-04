"""
Config File Parser
==================

Utilities for reading and parsing project configuration files
(package.json, pyproject.toml, composer.json, etc.).
"""

import json
import tomllib
from pathlib import Path


class ConfigParser:
    """Parses project configuration files."""

    def __init__(self, project_dir: Path):
        """
        Initialize config parser.

        Args:
            project_dir: Root directory of the project
        """
        self.project_dir = Path(project_dir).resolve()

    def read_json(self, filename: str) -> dict | None:
        """Read a JSON object from project root; None when it is not one."""
        try:
            with open(self.project_dir / filename, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            # Missing, unreadable, not UTF-8 or not JSON: no config to read.
            return None
        return data if isinstance(data, dict) else None

    def read_toml(self, filename: str) -> dict | None:
        """Read a TOML file from project root."""
        try:
            with open(self.project_dir / filename, "rb") as f:
                return tomllib.load(f)
        except FileNotFoundError:
            return None
        except Exception as e:
            # Handle both tomllib.TOMLDecodeError and tomli.TOMLDecodeError
            if "TOMLDecodeError" in type(e).__name__:
                return None
            raise

    def read_text(self, filename: str) -> str | None:
        """Read a text file from project root."""
        try:
            with open(self.project_dir / filename, encoding="utf-8") as f:
                return f.read()
        except (OSError, UnicodeDecodeError):
            return None

    def file_exists(self, *paths: str) -> bool:
        """Check if any of the given files/patterns exist."""
        for p in paths:
            # Handle glob patterns
            if "*" in p:
                if list(self.project_dir.glob(p)):
                    return True
            else:
                if (self.project_dir / p).exists():
                    return True
        return False

    def glob_files(self, pattern: str) -> list[Path]:
        """Find files matching a pattern."""
        return list(self.project_dir.glob(pattern))
