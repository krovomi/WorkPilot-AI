"""The AI code reviewer in the cases `test_ai_code_review.py` does not play.

A diff of several files with new and deleted ones and text before the first
header, raw code reviewed as a single file, a change too large for one commit,
a custom rule whose pattern is not a valid regex, and a review whose score
falls to "Significant Issues".
"""

from __future__ import annotations

from review.ai_code_review import (
    AICodeReviewer,
    ReviewCategory,
    ReviewRule,
    ReviewSeverity,
    parse_unified_diff,
)

DIFF = """preamble that is not part of any file
diff --git a/src/new.py b/src/new.py
new file mode 100644
--- /dev/null
+++ b/src/new.py
@@ -0,0 +1 @@
+x = 1
diff --git a/src/old.py b/src/old.py
deleted file mode 100644
--- a/src/old.py
+++ /dev/null
@@ -1 +0,0 @@
-y = 2
"""


def test_a_diff_of_several_files_marks_the_new_and_the_deleted() -> None:
    new, old = parse_unified_diff(DIFF)
    assert (new.file_path, new.is_new_file, new.is_deleted) == (
        "src/new.py",
        True,
        False,
    )
    assert (old.file_path, old.is_new_file, old.is_deleted) == (
        "src/old.py",
        False,
        True,
    )


def test_raw_code_is_reviewed_as_one_file_and_many_issues_are_significant():
    raw = "\n".join(f"value_{i} = eval(user_input_{i})" for i in range(6))
    result = AICodeReviewer().review_diff(raw, language="python", file_path="a.py")
    assert result.files_reviewed == 1
    assert {c.file_path for c in result.comments} == {"a.py"}
    assert result.overall_score < 50
    assert "Significant Issues" in result.summary


def test_a_change_too_large_for_one_commit_is_flagged() -> None:
    body = "".join(f"+line_{i} = {i}\n" for i in range(301))
    diff = (
        "diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n"
        f"@@ -0,0 +1,301 @@\n{body}"
    )
    result = AICodeReviewer().review_diff(diff)
    assert [c.rule_id for c in result.comments if c.rule_id == "META001"] == ["META001"]


def test_a_rule_with_an_invalid_pattern_is_skipped() -> None:
    reviewer = AICodeReviewer()
    reviewer.add_rule(
        ReviewRule(
            rule_id="BROKEN",
            pattern="([unclosed",
            message="never shown",
            severity=ReviewSeverity.ERROR,
            category=ReviewCategory.STYLE,
        )
    )
    result = reviewer.review_diff("x = 1", language="python", file_path="a.py")
    assert all(c.rule_id != "BROKEN" for c in result.comments)
