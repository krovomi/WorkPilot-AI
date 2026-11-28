"""A task with no spec folder has no known birth."""

from __future__ import annotations

from brain.spec_birth import born_at


def test_no_spec_folder_has_no_birth():
    assert born_at(None) is None
