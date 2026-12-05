"""The JQL of a search in the import panel.

A search is a few choices (words, my tickets, the open sprints, the
unfinished ones, types, statuses) and, for whoever writes it, a JQL of their
own. They are joined with ``AND`` under the project's clause. Every value
the app writes is quoted (``"…"``, backslash and quote escaped), so a value
stays a value; a person's JQL is put between parentheses as a whole, and its
``ORDER BY`` goes last. A JQL that names ``project`` chooses its projects.

Jira's text search reads its operators (``+ - & | ! ( ) { } [ ] ^ ~ * ? \\ :``)
inside a phrase: the words typed are searched as words, those characters
read as spaces.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

#: Characters of the words or the JQL a search takes.
MAX_TEXT = 200
MAX_JQL = 2000
#: Types or statuses one search names, and the length of each.
MAX_VALUES = 20
MAX_VALUE = 255

_TEXT_OPERATORS = re.compile(r"[+\-&|!(){}\[\]^~*?\\:\"/]")
_ORDER_BY = re.compile(r"\border\s+by\b", re.IGNORECASE)
_PROJECT_CLAUSE = re.compile(
    r"\bproject\s*(=|!=|~|in\b|not\s+in\b|is\b)", re.IGNORECASE
)
DEFAULT_ORDER = "ORDER BY created DESC"


class InvalidSearch(ValueError):
    """A search the app refuses before asking Jira."""


@dataclass
class Search:
    """What the panel asks for; empty means the project's newest issues."""

    text: str = ""
    jql: str = ""
    mine: bool = False
    current_sprint: bool = False
    open_only: bool = False
    types: list[str] = field(default_factory=list)
    statuses: list[str] = field(default_factory=list)


def quote(value: str) -> str:
    """A JQL string literal."""
    return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _no_control(value: str, what: str) -> str:
    if any(ord(char) < 0x20 and char not in "\t\n\r" for char in value):
        raise InvalidSearch(f"{what} holds a control character")
    return value


def search_words(text: str) -> str:
    """The words of a text search, without what Jira would read as operators."""
    words = _TEXT_OPERATORS.sub(" ", _no_control(text, "text"))
    return " ".join(words.split())


def _outside_quotes(jql: str) -> list[bool]:
    """For each character, whether it is outside a quoted string."""
    outside: list[bool] = []
    quote_char: str | None = None
    escaped = False
    for char in jql:
        outside.append(quote_char is None)
        if escaped:
            escaped = False
        elif char == "\\":
            escaped = True
        elif quote_char is None and char in "\"'":
            quote_char = char
        elif char == quote_char:
            quote_char = None
    return outside


def _split_order(jql: str) -> tuple[str, str]:
    """A JQL's condition and its ``ORDER BY`` (empty when it has none)."""
    outside = _outside_quotes(jql)
    for match in _ORDER_BY.finditer(jql):
        if outside[match.start()]:
            return jql[: match.start()].strip(), jql[match.start() :].strip()
    return jql.strip(), ""


def names_project(jql: str) -> bool:
    """Whether a JQL chooses its projects itself (outside its quoted strings)."""
    outside = _outside_quotes(jql)
    return any(outside[m.start()] for m in _PROJECT_CLAUSE.finditer(jql))


def _values(values: list[str], what: str) -> list[str]:
    if len(values) > MAX_VALUES:
        raise InvalidSearch(f"At most {MAX_VALUES} {what}")
    cleaned: list[str] = []
    for value in values:
        text = _no_control(str(value), what).strip()
        if not text or len(text) > MAX_VALUE:
            raise InvalidSearch(f"Invalid {what}: {text[:40]}")
        if text not in cleaned:
            cleaned.append(text)
    return cleaned


def build_jql(project_key: str | None, search: Search) -> str:
    """The JQL of a search in a project (``project_key`` None: no project clause)."""
    if len(search.text) > MAX_TEXT:
        raise InvalidSearch(f"At most {MAX_TEXT} characters of text")
    if len(search.jql) > MAX_JQL:
        raise InvalidSearch(f"At most {MAX_JQL} characters of JQL")
    # Line breaks read as spaces; spaces inside quoted values are kept.
    own = re.sub(r"[\t\r\n]", " ", _no_control(search.jql, "JQL")).strip()
    condition, order = _split_order(own)

    clauses: list[str] = []
    if project_key and not names_project(condition):
        clauses.append(f"project = {quote(project_key)}")
    if condition:
        clauses.append(f"({condition})")
    words = search_words(search.text)
    if words:
        clauses.append(f"text ~ {quote(words)}")
    if search.mine:
        clauses.append("assignee = currentUser()")
    if search.current_sprint:
        clauses.append("sprint in openSprints()")
    if search.open_only:
        clauses.append("statusCategory != Done")
    types = _values(search.types, "types")
    if types:
        clauses.append(f"issuetype in ({', '.join(quote(t) for t in types)})")
    statuses = _values(search.statuses, "statuses")
    if statuses:
        clauses.append(f"status in ({', '.join(quote(s) for s in statuses)})")

    where = " AND ".join(clauses)
    return f"{where} {order or DEFAULT_ORDER}".strip()
