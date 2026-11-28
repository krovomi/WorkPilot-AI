"""The code mode marker is written only into a spec folder that exists."""

from __future__ import annotations

from pathlib import Path

from code_mode import native


def test_no_spec_folder_gets_no_marker(tmp_path: Path):
    gone = tmp_path / "001-gone"

    native._write_marker(None, True)
    native._write_marker(gone, True)

    assert not gone.exists()
    assert list(tmp_path.iterdir()) == []
