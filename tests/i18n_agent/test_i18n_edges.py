"""The i18n agent at its edges: catalogs that do not read, styles that do not mirror, keys for every stack, translations a model gets wrong, catalogs that cannot take a key."""

from __future__ import annotations

import json
from pathlib import Path

import i18n_agent.audit as audit_module
import i18n_agent.catalogs as catalogs_module
import pytest
from i18n_agent.audit import _logical, audit, translate_catalogs
from i18n_agent.catalogs import catalog_files, discover_catalogs
from i18n_agent.i18n_scanner import I18nReport, I18nScanner
from i18n_agent.keys import KeyStyle, _join, _with_placeholders, snippet_for
from i18n_agent.parity import missing_plural_categories, physical_sides
from i18n_agent.translator import _answer, translate
from i18n_agent.usage import collect_usage
from i18n_agent.writers import add_entries


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _link(link: Path, target: Path) -> None:
    link.parent.mkdir(parents=True, exist_ok=True)
    try:
        link.symlink_to(target)
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")


# -- catalogs ------------------------------------------------------------------------


def test_catalogs_that_do_not_read_hold_no_entry(tmp_path: Path, monkeypatch):
    _write(tmp_path, "package.json", '{"name": "shop"}')
    _write(tmp_path, "i18n/en.json", '{"save": "Save"}')
    _write(tmp_path, "i18n/fr.json", "{broken")
    _write(tmp_path, "i18n/de.json", '["a list"]')
    _write(tmp_path, "config/locales/es.yml", "es: [unclosed")
    _write(
        tmp_path,
        "src/locale/messages.it.xlf",
        "<xliff><trans-unit id='save'>Salva</trans-unit></xliff>",
    )
    _write(
        tmp_path,
        "src/locale/messages.xlf",
        "<xliff><trans-unit id='save'>Save</trans-unit></xliff>",
    )
    _link(tmp_path / "i18n" / "pt.json", tmp_path / "gone.json")
    big = _write(tmp_path, "i18n/nl.json", json.dumps({"save": "Opslaan" * 10}))
    monkeypatch.setattr(catalogs_module, "_MAX_BYTES", big.stat().st_size - 1)

    found = {(f.locale, f.catalog, f.format) for f in catalog_files(tmp_path)}
    assert ("en", "messages", "json") in found and ("it", "xliff", "xliff") in found
    assert ("en", "xliff", "xliff") in found
    assert not any(f.path.name == "package.json" for f in catalog_files(tmp_path))
    catalogs = discover_catalogs(tmp_path)
    assert catalogs["en"]["messages"] == {"save": "Save"}
    assert catalogs["it"]["xliff"] == {"save": "Salva"}
    assert {"fr", "de", "es", "pt", "nl"}.isdisjoint(catalogs)


# -- the audit ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("found", "logical"),
    [
        ("text-align: left", "text-align: start"),
        ("float: right", "float: inline-end"),
        ("float-right", "float-end"),
        ("md:pr-4", "pe"),
        ("rounded-l-lg", "rounded-s"),
        ("", ""),
    ],
)
def test_a_physical_side_is_named_by_its_logical_one(found, logical):
    # A CSS value is named after its property, not after its last word.
    assert _logical(found) == logical


def test_a_project_without_ui_sources_or_key_calls_has_only_catalog_issues(
    tmp_path: Path,
):
    _write(
        tmp_path,
        "locales/en/common.json",
        '{"files_one": "One file", "files_other": "{{count}} files"}',
    )
    _write(
        tmp_path,
        "locales/fr/common.json",
        '{"files_one": "Un fichier", "extra": "En trop"}',
    )
    _write(tmp_path, "server/main.go", 'package main\nfunc main() { println("hi") }\n')
    report = audit(tmp_path)
    kinds = {(i["issueType"], i["locale"]) for i in report["issues"]}
    assert ("missing_plural", "fr") in kinds
    assert ("unused_key", "fr") in kinds
    assert not any(i["issueType"] == "orphan_key" for i in report["issues"])
    assert report["rtlLocales"] == []


def test_right_to_left_styles_are_read_from_style_sheets_and_capped(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path, "src/locales/en.json", '{"save": "Save"}')
    _write(tmp_path, "src/locales/ar.json", '{"save": "حفظ"}')
    for n in range(6):
        _write(tmp_path, f"src/styles/s{n}.css", "a { margin-left: 4px; }\n" * 25)
    _write(tmp_path, "src/styles/locked.css", "a { padding-right: 1px; }\n")
    read_text = Path.read_text

    def locked(self, *args, **kwargs):
        if self.name == "locked.css":
            raise OSError("locked")
        return read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", locked)
    report = audit(tmp_path)
    rtl = [i for i in report["issues"] if i["issueType"] == "rtl_side"]
    assert report["rtlLocales"] == ["ar"]
    assert len(rtl) == audit_module._RTL_CAP
    assert rtl[0]["proposedValue"] == "margin-inline-start"
    assert not any(i["file"].endswith("locked.css") for i in rtl)


def test_sources_too_big_or_unreadable_are_passed_over(tmp_path: Path, monkeypatch):
    _write(tmp_path, "src/big.tsx", "// " + "x" * 1_000_001)
    _link(tmp_path / "src" / "gone.tsx", tmp_path / "nowhere.tsx")
    _write(tmp_path, "src/app.tsx", "export const A = () => <p>{t('save')}</p>;\n")
    assert audit_module._read_sources(tmp_path) == {
        "src/app.tsx": "export const A = () => <p>{t('save')}</p>;\n"
    }


def _fake_model(prefix: str = "[x] "):
    def ask(prompt: str, _dir: str | None) -> str:
        start = prompt.index("{\n")
        batch = json.loads(prompt[start : prompt.index("\n}", start) + 2])
        return json.dumps({k: prefix + v for k, v in batch.items()})

    return ask


def test_catalogs_without_a_reference_or_a_gap_are_left_and_the_budget_holds(
    tmp_path: Path, monkeypatch
):
    _write(tmp_path, "locales/en/common.json", '{"save": "Save", "open": "Open"}')
    _write(
        tmp_path, "locales/fr/common.json", '{"save": "Enregistrer", "open": "Ouvrir"}'
    )
    _write(tmp_path, "locales/de/common.json", "{}")
    _write(tmp_path, "locales/es/common.json", "{}")
    _write(tmp_path, "locales/fr/admin.json", '{"ban": "Bannir"}')
    monkeypatch.setattr(audit_module, "MAX_KEYS", 2)
    result = translate_catalogs(tmp_path, ask=_fake_model())
    assert result["written"] == [
        {"file": "locales/de/common.json", "locale": "de", "count": 2}
    ]
    assert result["skipped"] == 2


# -- the scanner ----------------------------------------------------------------------------


def test_an_empty_report_and_an_empty_reference():
    report = I18nReport()
    report.issues = []
    assert report.summary == "No issues"
    scanner = I18nScanner()
    assert scanner.compute_coverage({}, {"fr": {"a": "b"}}) == {}
    extra = scanner.compare_locale_files({"a": "A"}, {"a": "A", "b": "B"}, "fr")
    assert [(i.issue_type.value, i.key) for i in extra] == [("unused_key", "b")]
    many = scanner.compare_locale_files(
        {"files_one": "One", "files_other": "Many"},
        {"files_one": "Un", "files_many": "Beaucoup", "files_other": "Plusieurs"},
        "fr",
    )
    assert many == []  # fr's _many form sits beside the reference's own forms


# -- keys ------------------------------------------------------------------------------------


def test_keys_are_joined_in_the_catalogs_case():
    assert _join([], "camel") == "text"
    assert _join(["save", "file"], "kebab") == "save-file"
    assert (
        _with_placeholders("Hi ${user.name}", KeyStyle("camel", True, "%{x}"))
        == "Hi %{name}"
    )


@pytest.mark.parametrize(
    ("path", "snippet"),
    [
        ("Views/Main.xaml", "{x:Static res:Strings.k}"),
        ("resources/views/home.php", "{{ __('k') }}"),
        ("templates/home.twig", "{{ 'k'|trans }}"),
        ("app/views/home.erb", "<%= t('k') %>"),
        ("templates/home.hbs", '{{t "k"}}'),
        ("lib/home.dart", "AppLocalizations.of(context)!.k"),
        ("Sources/Home.swift", 'String(localized: "k")'),
        ("app/src/Home.kt", "getString(R.string.k)"),
        ("app/views.py", '_("k")'),
        ("lib/home.ex", 't("k")'),
    ],
)
def test_each_stack_reads_a_key_its_own_way(path, snippet):
    assert snippet_for(path, "k") == snippet


# -- plurals and sides ------------------------------------------------------------------------


def test_plural_forms_are_checked_only_for_known_languages():
    assert list(missing_plural_categories("tlh", {"files_one": "x"})) == []
    icu = {"files": "{count, plural, one {# fichier} other {# fichiers}}"}
    assert list(missing_plural_categories("fr", icu)) == []


def test_sides_are_listed_up_to_the_limit():
    text = "a { margin-left: 1px; }\n" * 5
    assert len(physical_sides("x.css", text, limit=3)) == 3


# -- translations -------------------------------------------------------------------------------


@pytest.mark.parametrize("text", ["no object here", "{broken}", '["a"]'])
def test_an_answer_that_is_no_object_is_empty(text):
    assert _answer(text) in ({}, {"a": None}) and _answer(text) == {}


def test_a_translation_that_loses_its_placeholder_is_rejected():
    result = translate(
        {"hello": "Hello {{name}}"},
        "en",
        "fr",
        "common",
        ask=lambda *_: '{"hello": "Bonjour"}',
    )
    assert result.translated == {} and result.rejected == {"hello": "placeholders"}


def test_the_model_is_asked_through_the_one_shot_path(monkeypatch):
    import core.oneshot as oneshot

    async def fake(prompt, **kwargs):
        assert kwargs["max_turns"] == 1
        return '{"save": "Enregistrer"}'

    monkeypatch.setattr(oneshot, "oneshot_completion", fake)
    result = translate({"save": "Save"}, "en", "fr", "common", project_dir="/p")
    assert result.translated == {"save": "Enregistrer"}


def test_a_key_built_from_nothing_makes_the_usage_dynamic():
    usage = collect_usage({"a.ts": "t(`${section}.title`)"})
    assert usage.dynamic is True and usage.prefixes == set()


# -- writing ------------------------------------------------------------------------------------


def test_keys_that_cannot_live_in_the_catalog_are_not_added(tmp_path: Path):
    flat = _write(tmp_path, "flat.json", '{"a.b": "x", "c": "y"}')
    assert add_entries(flat, "json", {"a.b": "z", "c": "w"}, set()) == []

    nested = _write(tmp_path, "nested.json", '{"a": "text", "b": {"c": "d"}}')
    assert add_entries(nested, "json", {"a.x": "1", "b.c": "2", "b.e": "3"}, set()) == [
        "b.e"
    ]

    listed = _write(tmp_path, "list.json", '["a list"]')
    assert add_entries(listed, "json", {"k": "v"}, set()) == []

    arb = _write(tmp_path, "app_fr.arb", '{"@@locale": "fr"}')
    assert add_entries(arb, "arb", {"save": "Enregistrer"}, set()) == ["save"]
    assert json.loads(arb.read_text(encoding="utf-8"))["save"] == "Enregistrer"

    broken = _write(tmp_path, "Strings.fr.resx", "<root>")
    assert add_entries(broken, "resx", {"save": "Enregistrer"}, set()) == []
    assert broken.read_text(encoding="utf-8") == "<root>"
