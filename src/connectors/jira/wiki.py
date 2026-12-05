"""Jira Data Center's wiki markup, escaped.

Data Center renders a comment as wiki markup: ``[text|url]`` is a link,
``[~name]`` a mention, ``{code}`` a macro, ``*b*`` bold. A text written for a
person to read is escaped with a backslash before each markup character, so
Jira shows it as it was written and none of it acts.
"""

from __future__ import annotations

import re

#: Every character the wiki renderer gives a meaning to.
_MARKUP = re.compile(r"([\\\[\]{}|*_^~+\-?!#])")


def escape_wiki(text: str) -> str:
    """``text`` with a backslash before each wiki markup character."""
    return _MARKUP.sub(r"\\\1", text)
