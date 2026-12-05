"""The translation editor and scaler at their edges: files that are missing or not objects, keys too long or in the way, renames that move nothing, folders that cannot be listed."""

from __future__ import annotations

import json
from pathlib import Path

import i18n_scaler.editor as editor_module
import pytest
from i18n_scaler.editor import (
    EditorError,
    Operation,
    apply_operations,
    find_locale_roots,
    load_namespace,
)
from i18n_scaler.scaler import I18nAutoScaler, LocaleCoverage, PlaceholderStrategy


def _nested(root: Path, locale: str, namespace: str, data: object) -> Path:
    path = root / locale / f"{namespace}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    return path


def _code(excinfo) -> str:
    return excinfo.value.reason


# -- reading ---------------------------------------------------------------------------


def test_a_locale_without_the_namespace_reads_as_empty(tmp_path: Path):
    _nested(tmp_path, "en", "common", {"save": "Save", "only": {"en": "x"}})
    _nested(tmp_path, "fr", "other", {"x": "y"})
    view = load_namespace(tmp_path, "common", reference_locale="de")
    by_key = {e.key: e for e in view.entries}
    assert by_key["save"].values["fr"] is None
    assert by_key["save"].placeholder_mismatch is False

    result = apply_operations(
        tmp_path, "common", [Operation("set", "save", values={"fr": "Enregistrer"})]
    )
    assert json.loads(
        (tmp_path / "fr" / "common.json").read_text(encoding="utf-8")
    ) == {"save": "Enregistrer"}
    assert len(result.written) == 1


def test_a_file_that_is_not_an_object_is_refused(tmp_path: Path):
    _nested(tmp_path, "en", "common", {"save": "Save"})
    _nested(tmp_path, "fr", "common", ["a list"])
    with pytest.raises(EditorError) as refused:
        load_namespace(tmp_path, "common")
    assert _code(refused) == "not-an-object"


def test_a_folder_without_locales_is_refused(tmp_path: Path):
    (tmp_path / "scripts").mkdir()
    for call in (
        lambda: load_namespace(tmp_path, "common"),
        lambda: apply_operations(tmp_path, "common", []),
    ):
        with pytest.raises(EditorError) as refused:
            call()
        assert _code(refused) == "no-locales"


# -- editing -----------------------------------------------------------------------------


@pytest.fixture
def locales(tmp_path: Path) -> Path:
    _nested(
        tmp_path, "en", "common", {"save": "Save", "menu": {"file": {"open": "Open"}}}
    )
    _nested(tmp_path, "fr", "common", {"menu": {"file": {"open": "Ouvrir"}}})
    return tmp_path


@pytest.mark.parametrize(
    ("operation", "code"),
    [
        (Operation("set", "k" * 600, values={"en": "x"}), "key-too-long"),
        (Operation("set", "save", values={"en": "x" * 20_001}), "value-too-long"),
        (Operation("set", "menu.file", values={"en": "File"}), "key-nests-under"),
        (Operation("delete", "nope"), "unknown-key"),
        (Operation("rename", "nope", new_key="still"), "unknown-key"),
    ],
)
def test_an_edit_that_does_not_hold_is_refused_and_nothing_is_written(
    locales: Path, operation, code
):
    before = (locales / "en" / "common.json").read_text(encoding="utf-8")
    with pytest.raises(EditorError) as refused:
        apply_operations(locales, "common", [operation])
    assert _code(refused) == code
    assert (locales / "en" / "common.json").read_text(encoding="utf-8") == before


def test_a_rename_moves_the_key_where_it_is_and_to_itself_moves_nothing(locales: Path):
    same = apply_operations(
        locales, "common", [Operation("rename", "save", new_key="save")]
    )
    assert same.written == []
    moved = apply_operations(
        locales, "common", [Operation("rename", "save", new_key="actions.save")]
    )
    assert [Path(p).parent.name for p in moved.written] == ["en"]
    en = json.loads((locales / "en" / "common.json").read_text(encoding="utf-8"))
    assert en["actions"] == {"save": "Save"} and "save" not in en


def test_a_fingerprint_for_a_locale_not_here_is_ignored(locales: Path):
    view = load_namespace(locales, "common")
    result = apply_operations(
        locales,
        "common",
        [Operation("set", "save", values={"fr": "Enregistrer"})],
        expected_fingerprints={**view.fingerprints, "de": "0" * 16},
    )
    assert len(result.written) == 1


# -- finding locale folders --------------------------------------------------------------


def _project_with_roots(root: Path, names: list[str]) -> None:
    for name in names:
        _nested(root / name / "locales", "en", "common", {"a": "A"})
        _nested(root / name / "locales", "fr", "common", {"a": "B"})


def test_the_walk_stops_deep_down_and_at_the_cap(tmp_path: Path, monkeypatch):
    _project_with_roots(tmp_path, ["web", "mobile"])
    monkeypatch.setattr(editor_module, "MAX_CANDIDATES", 1)
    assert len(find_locale_roots(tmp_path)) == 1
    monkeypatch.setattr(editor_module, "MAX_CANDIDATES", 12)
    monkeypatch.setattr(editor_module, "MAX_SCAN_DEPTH", 1)
    assert find_locale_roots(tmp_path) == []


def test_a_folder_seen_twice_or_unreadable_is_offered_once(tmp_path: Path):
    _project_with_roots(tmp_path, ["web"])
    try:
        (tmp_path / "i18n").symlink_to(
            tmp_path / "web" / "locales", target_is_directory=True
        )
        (tmp_path / "web" / "locales" / "lang").symlink_to(
            ".", target_is_directory=True
        )
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")
    roots = find_locale_roots(tmp_path)
    assert [r.locales for r in roots] == [["en", "fr"]]

    class Broken(I18nAutoScaler):
        def discover_locales(self, *_args, **_kwargs):
            raise OSError("unreadable")

    assert find_locale_roots(tmp_path, scaler=Broken()) == []


def test_a_project_that_is_itself_the_locale_folder_is_not_offered_again(
    tmp_path: Path,
):
    _nested(tmp_path, "en", "common", {"a": "A"})
    _nested(tmp_path, "fr", "common", {"a": "B"})
    try:
        (tmp_path / "lang").symlink_to(".", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symbolic links cannot be created here")
    assert find_locale_roots(tmp_path) == []


# -- the scaler -----------------------------------------------------------------------------


def test_coverage_counts_empty_and_copied_values_as_placeholders():
    assert LocaleCoverage("fr", 0, 0, 0).coverage_ratio == 0.0
    scaler = I18nAutoScaler(placeholder_strategy=PlaceholderStrategy.SOURCE_VALUE)
    [fr] = scaler.coverage(
        {"save": "Save", "open": "Open", "quit": "Quit"},
        {"fr": {"save": "", "open": "Open", "quit": "Quitter"}},
    )
    assert (fr.translated_keys, fr.placeholder_keys) == (1, 2)


def test_a_folder_that_cannot_be_listed_holds_no_locale(tmp_path: Path, monkeypatch):
    root = tmp_path / "fr"
    root.mkdir()
    (root / "common.json").write_text("{}", encoding="utf-8")

    def refuse(self, _pattern):
        raise OSError("permission denied")

    monkeypatch.setattr(Path, "glob", refuse)
    scaler = I18nAutoScaler()
    assert scaler._read_flat_layout(root) == {}
    assert scaler._looks_like_locale_dir(root) is False
