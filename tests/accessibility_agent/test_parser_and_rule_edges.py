"""Edges of the markup parser, the rules, the fixes and the score history."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from accessibility_agent import AccessibilityScanner
from accessibility_agent.contrast import (
    Tokens,
    contrast_ratio,
    load_tokens,
    pairs_in_classes,
    pairs_in_css,
    pairs_in_style,
    parse_color,
)
from accessibility_agent.fixer import (
    Fix,
    _edit,
    _proposal,
    apply_fixes,
    propose,
    suggest_alt,
)
from accessibility_agent.generated import check_generated
from accessibility_agent.markup import parse
from accessibility_agent.rules import RULES, Hit, check
from accessibility_agent.score import append_history, read_history


def _rules(path: str, content: str, level: str = "AA", tokens=None) -> list[str]:
    return [h.rule.rule_id for h in check(parse(path, content), tokens, level)]


class TestMarkup:
    def test_get_returns_a_bound_value_and_static_does_not(self):
        el = parse("a.vue", '<img :alt="label" src="x.png">').elements[0]
        assert el.get("alt") == "label"
        assert el.static("alt") is None
        assert el.get("missing") is None

    def test_line_of_counts_newlines(self):
        markup = parse("a.html", "<p>\n\n<b>x</b></p>")
        assert markup.line_of(0) == 1
        assert markup.line_of(len(markup.text)) == 3

    def test_svelte_bind_is_a_bound_attribute(self):
        el = parse("a.svelte", "<input bind:value={name}>").elements[0]
        assert el.attrs["value"].bound

    def test_unquoted_values_keep_a_self_closing_slash_out(self):
        el = parse("a.html", "<img src=a.png/><input value=@model>").elements
        assert el[0].static("src") == "a.png" and el[0].self_closing
        assert el[1].attrs["value"].bound  # Razor-like `@model`

    def test_an_unquoted_value_at_the_end_of_the_text(self):
        # `=` then nothing: the tag never closes, so it is not an element.
        assert parse("a.html", "<img alt=").elements == []
        assert parse("a.html", "<img   ").elements == []

    def test_a_tag_that_never_closes_is_not_an_element(self):
        assert parse("a.html", "<img alt='x'").elements == []
        assert [e.name for e in parse("a.html", "<a href='#' <b>x</b>").elements] == [
            "b"
        ]

    def test_stray_quotes_slashes_and_symbols_are_skipped(self):
        el = parse("a.html", "<img \"x\" = / src='a.png' alt=  'y'>").elements[0]
        assert el.static("src") == "a.png"
        assert el.static("alt") == "y"

    def test_a_broken_close_tag_is_skipped(self):
        markup = parse("a.html", "<div>a</ 1><span>b</span></div>")
        assert [e.name for e in markup.elements] == ["div", "span"]

    def test_raw_text_elements_keep_their_content(self):
        markup = parse("a.html", "<pre><b>x</b></pre><p>y</p>")
        assert [e.name for e in markup.elements] == ["pre", "p"]
        assert markup.elements[0].inner == "<b>x</b>"
        unclosed = parse("a.html", "<script>let a = '<b>'")
        assert unclosed.elements[0].inner == "let a = '<b>'"

    def test_an_open_element_runs_to_the_end(self):
        markup = parse("a.html", "<div><span>text")
        assert markup.elements[0].inner == "<span>text"
        assert markup.elements[1].inner == "text"


class TestRules:
    @pytest.mark.parametrize(
        "inner",
        [
            "<svg><title></title></svg>",
            '<span aria-label="Close"></span>',
            "<span {...props}></span>",
        ],
    )
    def test_a_button_named_by_its_content_passes(self, inner):
        assert "button-name" not in _rules("a.jsx", f"<button>{inner}</button>")

    def test_an_svg_image_needs_a_name(self):
        assert "svg-img-name" in _rules("a.html", '<svg role="img"></svg>')
        assert "svg-img-name" not in _rules(
            "a.html", '<svg role="img"><title>Logo</title></svg>'
        )

    def test_focusable_rules_for_hidden_content(self):
        hidden = '<div aria-hidden="true">{}</div>'
        assert "aria-hidden-focus" in _rules(
            "a.html", hidden.format('<span tabindex="0">x</span>')
        )
        assert "aria-hidden-focus" not in _rules(
            "a.html", hidden.format('<span tabindex="-2">x</span>')
        )
        assert "aria-hidden-focus" in _rules(
            "a.html", hidden.format('<input type="text">')
        )
        assert "aria-hidden-focus" not in _rules(
            "a.html", hidden.format('<input type="hidden">')
        )

    def test_aria_labelledby_labels_a_control(self):
        content = '<span id="n">Name</span><input id="x" aria-labelledby="n">'
        assert "control-label" not in _rules("a.html", content)

    def test_a_role_heading_counts_its_aria_level(self):
        content = '<h1>a</h1><div role="heading" aria-level="3">b</div>'
        assert "heading-order" in _rules("a.html", content)

    def test_only_the_viewport_meta_is_checked(self):
        content = '<meta name="description" content="user-scalable=no">'
        assert "meta-viewport" not in _rules("a.html", content)

    def test_a_javascript_link_is_not_a_valid_anchor(self):
        assert "anchor-is-valid" in _rules("a.html", '<a href="javascript:go()">x</a>')

    def test_aaa_contrast_is_only_reported_at_aaa(self):
        # #767676 on white is 4.54: AA passes, AAA (7:1) does not.
        css = '<p style="color: #767676; background-color: #fff">x</p>'
        assert "color-contrast-enhanced" in _rules("a.html", css, level="AAA")
        assert "color-contrast-enhanced" not in _rules("a.html", css)
        assert "color-contrast" in _rules(
            "a.html", '<p style="color: #aaa; background: #fff">x</p>'
        )

    def test_an_inline_link_is_exempt_from_target_size(self):
        content = '<p><a href="/x" style="width: 10px; height: 10px">x</a></p>'
        assert "target-size" not in _rules("a.html", content)
        assert "target-size" in _rules(
            "a.html", '<a href="/x" style="width: 10px; height: 10px">x</a>'
        )


class TestContrast:
    @pytest.mark.parametrize("value", ["rgb(1, 2)", "rgb(a, b, c)", "hsl(x, 1%, 2%)"])
    def test_a_malformed_function_is_not_a_colour(self, value):
        assert parse_color(value) is None

    def test_a_see_through_foreground_is_blended_over_the_background(self):
        ratio = contrast_ratio(parse_color("rgba(0, 0, 0, 0.5)"), parse_color("#fff"))
        assert ratio is not None and 3 < ratio < 4

    def test_resolve_stops_on_empty_or_too_deep(self):
        assert Tokens().resolve("") is None
        loop = Tokens({"a": "b", "b": "a"})
        assert loop.resolve("a") is None
        assert Tokens({"brand": "#000"}).resolve("brand") == (0, 0, 0, 1.0)

    def test_a_token_map_that_is_not_a_mapping_maps_nothing(self, tmp_path):
        target = tmp_path / ".workpilot" / "accessibility-tokens.json"
        target.parent.mkdir()
        from accessibility_agent.contrast import TOKENS_FILE

        (tmp_path / TOKENS_FILE).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / TOKENS_FILE).write_text(
            json.dumps({"tokens": ["#000"]}), encoding="utf-8"
        )
        assert load_tokens(tmp_path).mapping == {}

    def test_pairs_with_an_unknown_colour_are_dropped(self):
        assert (
            pairs_in_css(".a { color: var(--nope); background: #fff }", Tokens()) == []
        )
        assert (
            pairs_in_css(".a { color: #000; background: rgba(0,0,0,0.2) }", Tokens())
            == []
        )

    def test_pairs_in_style(self):
        pair = pairs_in_style("color: #000; background-color: #fff", Tokens(), 4)
        assert pair is not None and pair.ratio == 21.0 and pair.line == 4

    def test_arbitrary_tailwind_values(self):
        pair = pairs_in_classes("text-[#000] bg-[#fff]", Tokens(), 1)
        assert pair is not None and pair.ratio == 21.0
        assert pairs_in_classes("text-[#000] bg-[rgba(0,0,0,0.5)]", Tokens(), 1) is None
        assert pairs_in_classes("text-[nope] bg-[#fff]", Tokens(), 1) is None


class TestFixes:
    def _hit(self, content: str, rule: str, path: str = "a.html"):
        markup = parse(path, content)
        return markup, next(
            h for h in check(markup, level="AAA") if h.rule.rule_id == rule
        )

    def test_the_title_or_a_figcaption_gives_the_alt(self):
        markup, hit = self._hit('<img title=" A cat " src="x.png">', "img-alt")
        assert _proposal(markup, hit, "en") == ("alt", "A cat", False)
        markup, hit = self._hit(
            "<figure><img src='x.png'><figcaption>The <b>team</b></figcaption></figure>",
            "img-alt",
        )
        assert _proposal(markup, hit, "en") == ("alt", "The team", False)

    def test_a_dynamic_figcaption_is_not_used(self):
        markup, hit = self._hit(
            "<figure><img src='a.png'><figcaption>{caption}</figcaption></figure>",
            "img-alt",
            "a.jsx",
        )
        assert _proposal(markup, hit, "en") is None

    def test_a_control_is_labelled_from_its_name(self):
        markup, hit = self._hit('<input name="firstName">', "control-label")
        assert _proposal(markup, hit, "en") == ("aria-label", "First name", False)

    def test_rules_without_an_element_or_a_fix_propose_nothing(self):
        markup = parse("a.html", "<p></p>")
        assert _proposal(markup, Hit(RULES["img-alt"], None, 1), "en") is None
        el = markup.elements[0]
        assert _proposal(markup, Hit(RULES["heading-order"], el, 1), "en") is None

    def test_tabindex_positive_is_replaced_in_place(self, tmp_path):
        page = tmp_path / "a.html"
        page.write_text('<div tabindex="3" onclick="x()">x</div>', encoding="utf-8")
        markup = parse("a.html", page.read_text(encoding="utf-8"))
        fixes = propose(markup, check(markup))
        wanted = {f for f, fix in fixes.items() if fix.rule_id == "tabindex-positive"}
        applied, missing = apply_fixes(tmp_path, wanted)
        assert [f.rule_id for f in applied] == ["tabindex-positive"] and not missing
        assert 'tabindex="0"' in page.read_text(encoding="utf-8")

    def test_an_edit_of_a_moved_tag_is_refused(self):
        el = parse("a.html", "<img src='x'>").elements[0]
        fix = Fix("id", "img-alt", "a.html", 1, "alt", "x", False)
        assert _edit("<div>.......</div>", el, fix) is None

    def test_a_replace_fix_without_the_attribute_inserts_it(self):
        el = parse("a.html", "<div>x</div>").elements[0]
        fix = Fix("id", "tabindex-positive", "a.html", 1, "tabindex", "0", True)
        assert _edit("<div>x</div>", el, fix) == '<div tabindex="0">x</div>'

    def test_a_file_that_is_not_text_is_skipped(self, tmp_path):
        (tmp_path / "a.html").write_bytes(b"\xff\xfe<img>")
        applied, missing = apply_fixes(tmp_path, {"img-alt:a.html:1:1"})
        assert not applied and missing == ["img-alt:a.html:1:1"]

    def test_suggest_alt_without_contexts_asks_nothing(self):
        assert suggest_alt([], "en") == {}

    @pytest.mark.parametrize("answer", ["no json here", "{not: json}"])
    def test_suggest_alt_ignores_an_answer_that_is_not_json(self, monkeypatch, answer):
        import core.oneshot

        async def model(prompt, **_options):
            return answer

        monkeypatch.setattr(core.oneshot, "oneshot_completion", model)
        assert suggest_alt([{"id": "a"}], "en") == {}

    def test_suggest_alt_without_a_model_is_empty(self, monkeypatch):
        import core.oneshot

        async def model(prompt, **_options):
            raise RuntimeError("no provider")

        monkeypatch.setattr(core.oneshot, "oneshot_completion", model)
        assert suggest_alt([{"id": "a"}], "en") == {}


class TestScoreAndGenerated:
    def _history(self, project: Path) -> Path:
        path = project / ".workpilot" / "accessibility" / "history.jsonl"
        path.parent.mkdir(parents=True)
        return path

    def test_unreadable_history_lines_are_skipped(self, tmp_path):
        path = self._history(tmp_path)
        path.write_text('not json\n{"score": 80}\n{"score": "x"}\n', encoding="utf-8")
        assert [e["score"] for e in read_history(tmp_path)] == [80]

    def test_a_linked_or_unreadable_history_reads_as_empty(self, tmp_path):
        path = self._history(tmp_path)
        other = tmp_path / "other.jsonl"
        other.write_text('{"score": 1}\n', encoding="utf-8")
        try:
            path.symlink_to(other)
        except (OSError, NotImplementedError):
            pytest.skip("symlinks need privileges on this platform")
        assert read_history(tmp_path) == []

    def test_a_history_that_cannot_be_read_reads_as_empty(self, tmp_path, monkeypatch):
        self._history(tmp_path).write_text('{"score": 1}\n', encoding="utf-8")

        def refuse(self, *args, **kwargs):
            raise PermissionError("denied")

        monkeypatch.setattr(Path, "read_text", refuse)
        assert read_history(tmp_path) == []

    def test_a_history_that_is_a_directory_is_not_read_or_written(self, tmp_path):
        path = self._history(tmp_path)
        path.mkdir()
        assert read_history(tmp_path) == []
        entry = append_history(
            tmp_path,
            {"score": 1, "targetLevel": "AA", "violations": [], "filesScanned": 1},
        )
        assert entry["score"] == 1

    def test_a_history_file_linked_elsewhere_is_left_alone(self, tmp_path):
        path = self._history(tmp_path)
        other = tmp_path / "other.jsonl"
        other.write_text("", encoding="utf-8")
        try:
            path.symlink_to(other)
        except (OSError, NotImplementedError):
            pytest.skip("symlinks need privileges on this platform")
        append_history(
            tmp_path,
            {"score": 1, "targetLevel": "AA", "violations": [], "filesScanned": 1},
        )
        assert other.read_text(encoding="utf-8") == ""

    def test_markup_the_scanner_cannot_read_scores_nothing(self, monkeypatch):
        def boom(self, files):
            raise RecursionError

        monkeypatch.setattr(AccessibilityScanner, "scan_files", boom)
        assert check_generated({"a.html": "<p></p>"}) is None

    def test_the_report_violations_alias_is_writable(self):
        report = AccessibilityScanner().scan_file("a.html", "<img src='x.png'>")
        assert report.critical_count == report.blocking_count
        report.violations = []
        assert report.findings == []
