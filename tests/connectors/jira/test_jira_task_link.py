"""A card linked to a Jira issue by hand names itself there by one comment:
``add_comment`` writes it as plain text (Cloud ADF, Data Center wiki markup
escaped), ``delete_comment`` removes it when the card is unlinked.

Jira is a local HTTP server answering like Jira Cloud (v3) or Data Center
(v2), so each request it would see is real.
"""

from __future__ import annotations

import pytest
from runners.jira.connector_call import MAX_COMMENT, CallError, call

from src.connectors.jira.wiki import escape_wiki

TEXT = "This ticket is linked to the WorkPilot task “Fix [the] *cart*” (042-fix-cart)."


@pytest.fixture(params=["cloud", "datacenter"])
def jira(request, fake_api, monkeypatch):
    """A connected Jira of each deployment, and its API root."""
    api = "/rest/api/3" if request.param == "cloud" else "/rest/api/2"
    fake_api.answer("GET", f"{api}/myself", {"accountId": "me", "name": "ada"})
    monkeypatch.setenv("JIRA_URL", fake_api.url)
    monkeypatch.setenv("JIRA_EMAIL", "ada@example.com")
    monkeypatch.setenv("JIRA_API_TOKEN", "jira-token")
    monkeypatch.setenv("JIRA_DEPLOYMENT", request.param)
    fake_api.api = api
    fake_api.deployment = request.param
    return fake_api


class TestAddComment:
    def test_writes_the_text_as_it_reads_and_gives_its_id(self, jira):
        jira.answer(
            "POST", f"{jira.api}/issue/WP-7/comment", {"id": "10042", "body": "x"}
        )

        assert call("add_comment", {"issue_key": "wp-7", "text": f"  {TEXT}\x00 "}) == {
            "id": "10042"
        }

        body = jira.last("POST", f"{jira.api}/issue/WP-7/comment")["json"]["body"]
        if jira.deployment == "datacenter":
            # Wiki markup is escaped: nothing in the title links or formats.
            assert body == escape_wiki(TEXT)
            assert "\\[the\\] \\*cart\\*" in body
        else:
            assert body["content"][0]["content"] == [{"type": "text", "text": TEXT}]

    @pytest.mark.parametrize("text", [None, "", "   ", "x" * (MAX_COMMENT + 1)])
    def test_a_missing_or_overlong_text_is_refused_before_jira(self, jira, text):
        with pytest.raises(CallError):
            call("add_comment", {"issue_key": "WP-7", "text": text})
        assert not [s for s in jira.seen if s["method"] == "POST"]

    def test_a_malformed_issue_key_is_refused(self, jira):
        with pytest.raises(CallError) as error:
            call("add_comment", {"issue_key": "WP-7/../x", "text": TEXT})
        assert error.value.code == "JIRA_INVALID_ISSUE_KEY"


class TestDeleteComment:
    def test_removes_the_comment(self, jira):
        jira.answer("DELETE", f"{jira.api}/issue/WP-7/comment/10042", None, status=204)

        assert call("delete_comment", {"issue_key": "WP-7", "comment_id": "10042"}) == {
            "deleted": True
        }
        assert jira.last("DELETE", f"{jira.api}/issue/WP-7/comment/10042")

    def test_a_comment_jira_no_longer_has_is_gone_already(self, jira):
        assert call("delete_comment", {"issue_key": "WP-7", "comment_id": "10042"}) == {
            "deleted": False
        }

    def test_a_refusal_is_said(self, jira):
        jira.answer(
            "DELETE",
            f"{jira.api}/issue/WP-7/comment/10042",
            {"errorMessages": ["You cannot delete this comment"]},
            status=400,
        )

        with pytest.raises(Exception, match="You cannot delete this comment"):
            call("delete_comment", {"issue_key": "WP-7", "comment_id": "10042"})

    @pytest.mark.parametrize("comment_id", [None, "", "12a", "1/../2", "1" * 19])
    def test_an_id_that_is_not_a_jira_comment_is_refused(self, jira, comment_id):
        with pytest.raises(CallError):
            call("delete_comment", {"issue_key": "WP-7", "comment_id": comment_id})
        assert not [s for s in jira.seen if s["method"] == "DELETE"]


class TestEscapeWiki:
    def test_every_markup_character_is_escaped(self):
        assert escape_wiki("a [b|c] {d} *e* _f_ ^g^ ~h~ +i+ -j- ??k?? !l! #m \\n") == (
            "a \\[b\\|c\\] \\{d\\} \\*e\\* \\_f\\_ \\^g\\^ \\~h\\~ \\+i\\+ \\-j\\- "
            "\\?\\?k\\?\\? \\!l\\! \\#m \\\\n"
        )

    def test_plain_text_is_left_as_it_is(self):
        assert escape_wiki("Fix the cart (042) @ada") == "Fix the cart (042) @ada"
