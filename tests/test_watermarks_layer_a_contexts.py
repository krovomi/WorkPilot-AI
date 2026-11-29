"""The vendored Layer A cleaner on the invisible characters that carry meaning
in context, and on each kind of carrier the inspector names.

`test_watermarks_vendor.py` pins what this integration assumes of upstream
(no ASCII touched, a zero-width space removed). These tests go one step
further, through the public `clean_text` / `inspect_text` only: a character
that is part of the visible text next to its own script (a variation selector
after an ideograph, a Mongolian free variation selector, a Khmer inherent
vowel, a Hangul filler, a flag's tag sequence, a hieroglyph quadrat control,
an Arabic number sign) survives a default clean, and the same character
floating elsewhere is reported under its own kind. Each case rests on the
Unicode standard, not on a choice of this vendor: a pin bump that changes one
of them changes what a cleaned file looks like, which is worth a look.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "apps" / "backend"))

from watermarks import runtime as wm_runtime  # noqa: E402

ENGINE = wm_runtime.engine()
FLAG_SCOTLAND = "\U0001f3f4\U000e0067\U000e0062\U000e0073\U000e0063\U000e0074\U000e007f"


def _clean(text: str) -> str:
    cleaned, _stats = ENGINE.clean_text(text)
    return cleaned


@pytest.mark.parametrize(
    "text",
    [
        pytest.param("ש‏", id="rtl-mark"),
        pytest.param("葛\U000e0100", id="ideograph-variation-supplement"),
        pytest.param("葛︀", id="ideograph-variation-selector"),
        pytest.param("ᠠ᠋", id="mongolian-fvs-after-its-letter"),
        pytest.param("ក឴", id="khmer-inherent-vowel"),
        pytest.param("ᄀᅠ", id="hangul-filler-after-jamo"),
        pytest.param("؀١٢", id="arabic-number-sign"),
        pytest.param("\U00013000\U00013430\U00013001", id="hieroglyph-quadrat"),
        pytest.param(FLAG_SCOTLAND, id="subdivision-flag"),
        pytest.param("❤️", id="dingbat-emoji-presentation"),
        pytest.param("↔️", id="arrow-emoji-presentation"),
        pytest.param("⭐️", id="star-emoji-presentation"),
        pytest.param("‼️", id="punctuation-emoji-presentation"),
        pytest.param("©️", id="copyright-emoji-presentation"),
    ],
)
def test_an_invisible_character_that_belongs_to_its_text_is_kept(text: str) -> None:
    assert _clean(text) == text


def test_a_mongolian_selector_still_binds_to_its_letter_across_a_carrier() -> None:
    # The zero-width space between them is a carrier: it goes, the selector
    # still follows its letter and stays.
    assert _clean("ᠠ​᠋") == "ᠠ᠋"


def test_a_flag_without_its_tags_or_end_keeps_only_the_flag() -> None:
    assert _clean("\U0001f3f4x") == "\U0001f3f4x"
    assert _clean("\U0001f3f4\U000e0067\U000e0062") == "\U0001f3f4"


def test_a_non_joiner_is_kept_inside_persian_and_removed_between_latin() -> None:
    persian = "\u0645\u06cc\u200c\u0631\u0648\u0645"
    assert _clean(persian) == persian
    assert _clean("a\u200cb") == "ab"


def test_a_lone_pop_direction_is_removed() -> None:
    assert _clean("a‬b") == "ab"


@pytest.mark.parametrize(
    ("text", "kind"),
    [
        ("a\U000e0041", "tag_chars"),
        ("a\U000e0100", "variation_selector"),
        ("a﷐", "noncharacter"),
        ("a⁥", "reserved_ignorable"),
        ("a", "private_use"),
        ("a\U0001d173b", "other_cf"),
        ("a\u00adb", "strip"),
    ],
)
def test_each_floating_carrier_is_reported_under_its_kind(text: str, kind: str) -> None:
    report = ENGINE.inspect_text(text)
    assert [hit.kind for hit in report.hits] == [kind]
    assert report.suspicious_total == 1
    assert _clean(text) == text.replace(text[1], "", 1)


def test_confusables_are_reported_only_when_asked() -> None:
    assert ENGINE.inspect_text("АBC").hits == []
    (hit,) = ENGINE.inspect_text("АBC", aggressive=True).hits
    assert hit.kind == "confusable"


def test_the_report_counts_hits_by_frequency_and_reads_as_text() -> None:
    report = ENGINE.inspect_text("a​b​c d")
    assert [(hit.kind, hit.count) for hit in report.hits] == [
        ("zwj_family", 2),
        ("space", 1),
    ]
    data = report.to_dict()
    assert data["hits"][0]["codepoint"] == "U+200B"
    assert data["hits"][0]["confidence"] == "probable"
    assert data["hits"][1]["confidence"] == "informational"
    assert data["hits"][0]["sample_offsets"] == [1, 3]
    text = ENGINE.human_report(report)
    assert text.startswith("Length: 7 chars\nSuspicious: 3\nHits:")
    assert "x2 @ [1, 3]" in text and "Note: Layer A only" in text


def test_nfkc_counts_what_it_changed() -> None:
    cleaned, stats = ENGINE.clean_text("ﬁle", nfkc=True)
    assert cleaned == "file"
    assert stats["nfkc_changed"] is True
    assert stats["replaced"]["NFKC_normalize"] >= 1
    same, stats = ENGINE.clean_text("file", nfkc=True)
    assert same == "file" and stats["nfkc_changed"] is False
