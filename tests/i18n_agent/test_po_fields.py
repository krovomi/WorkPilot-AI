"""A gettext catalog keeps its keys and texts whatever fields sit around them."""

from __future__ import annotations

from i18n_agent.catalogs import _po


def test_context_and_plural_fields_are_neither_key_nor_text():
    text = (
        'msgctxt "menu"\n'
        '"bar"\n'
        'msgid "Open"\n'
        'msgstr "Ouvrir"\n'
        "\n"
        'msgid "file"\n'
        'msgid_plural "files"\n'
        '"!"\n'
        'msgstr[0] "fichier"\n'
    )

    assert _po(text) == {"Open": "Ouvrir", "file": "fichier"}
