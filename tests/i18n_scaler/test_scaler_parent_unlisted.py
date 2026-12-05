"""A locale folder whose parent cannot be listed is read where it was picked."""

from __future__ import annotations

import json
from pathlib import Path

from i18n_scaler import I18nAutoScaler


def test_a_parent_that_cannot_be_listed_keeps_the_picked_folder(
    tmp_path: Path, monkeypatch
):
    picked = tmp_path / "locales" / "fr"
    picked.mkdir(parents=True)
    (picked / "common.json").write_text(
        json.dumps({"hello": "Bonjour"}), encoding="utf-8"
    )
    listing = Path.iterdir

    def iterdir(self):
        if self == picked.parent:
            raise PermissionError(13, "denied")
        return listing(self)

    monkeypatch.setattr(Path, "iterdir", iterdir)

    found = I18nAutoScaler().discover_locales(picked, catalogs=True)

    # Read for its catalogs, from the folder picked, not from the parent.
    assert found.root == picked
    assert found.locales == {"fr": {"common": {"hello": "Bonjour"}}}
