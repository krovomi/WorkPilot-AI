"""Every name the `core` package exports resolves, lazily."""

from __future__ import annotations

import core
import pytest


@pytest.mark.parametrize("name", core.__all__)
def test_an_exported_name_resolves(name):
    assert getattr(core, name) is not None


def test_an_unknown_name_is_an_attribute_error():
    assert not hasattr(core, "WorkspaceManager")
    with pytest.raises(AttributeError, match="no attribute 'Nope'"):
        _ = core.Nope
