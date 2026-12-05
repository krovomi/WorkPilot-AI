#!/usr/bin/env python3
"""
Codebase Map Management
=======================

What each file of the project is for — one note per file in the vault
(``knowledge/projects/<project>/memory/codebase/``), shared by every spec of
the project and every agent connected to the brain.
"""

from pathlib import Path

from .store import get_project_memory


def load_codebase_map(spec_dir: Path) -> dict[str, str]:
    """
    Load the project's codebase map.

    Returns:
        Dictionary mapping file paths to their purposes (empty when none).
    """
    memory = get_project_memory(spec_dir)
    return memory.load_codebase_map() if memory else {}
