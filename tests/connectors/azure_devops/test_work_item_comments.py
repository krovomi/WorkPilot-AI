"""The comment that names a linked card on its work item (docs/architecture/tracker-links.md).

Azure Boards renders a discussion comment as HTML: the connector escapes the
text so that a task title makes no tag, link or mention, and a comment the
work item no longer has counts as removed.
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.connectors.azure_devops import AzureDevOpsConnector
from src.connectors.azure_devops.exceptions import (
    APIError,
    AuthenticationError,
    WorkItemNotFoundError,
)
from src.connectors.azure_devops.work_items import comment_html

PROJECT = "TestProject"


class ServiceError(Exception):
    """Shaped like the SDK's AzureDevOpsServiceError (a `type_key`)."""

    def __init__(self, message: str, type_key: str = "") -> None:
        super().__init__(message)
        self.type_key = type_key


class TestCommentHtml:
    def test_markup_is_escaped_and_lines_kept(self):
        text = 'Fix <script>alert(1)</script> & "quotes" \'s\n<a href="x">@me</a>'
        assert comment_html(text) == (
            "Fix &lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &#x27;s"
            "<br>&lt;a href=&quot;x&quot;&gt;@me&lt;/a&gt;"
        )

    def test_plain_text_is_unchanged(self):
        assert comment_html("Linked to task 042-login (#42)") == (
            "Linked to task 042-login (#42)"
        )


class TestAddTextComment:
    def test_writes_the_escaped_text_and_gives_the_id(
        self, work_items_client, mock_wit_client
    ):
        mock_wit_client.add_comment.return_value = SimpleNamespace(id=50)

        assert work_items_client.add_text_comment(PROJECT, 42, "a <b>") == 50

        kwargs = mock_wit_client.add_comment.call_args.kwargs
        assert kwargs["project"] == PROJECT
        assert kwargs["work_item_id"] == 42
        assert kwargs["request"].text == "a &lt;b&gt;"

    @pytest.mark.parametrize(
        "answer", [SimpleNamespace(id=None), None, SimpleNamespace(id=0)]
    )
    def test_an_answer_without_id_is_an_error(
        self, work_items_client, mock_wit_client, answer
    ):
        mock_wit_client.add_comment.return_value = answer
        with pytest.raises(APIError, match="no id"):
            work_items_client.add_text_comment(PROJECT, 42, "t")

    @pytest.mark.parametrize(
        "error",
        [
            Exception("Operation returned a 404 status code."),
            ServiceError(
                "TF401232: Work item 42 does not exist", "WorkItemDoesNotExist"
            ),
            ServiceError("gone", "WorkItemNotFoundException"),
        ],
    )
    def test_a_missing_work_item_is_named(
        self, work_items_client, mock_wit_client, error
    ):
        mock_wit_client.add_comment.side_effect = error
        with pytest.raises(WorkItemNotFoundError) as caught:
            work_items_client.add_text_comment(PROJECT, 42, "t")
        assert caught.value.work_item_id == 42

    def test_other_failures_become_api_errors(self, work_items_client, mock_wit_client):
        mock_wit_client.add_comment.side_effect = Exception("boom")
        with pytest.raises(APIError, match="Failed to comment work item 42"):
            work_items_client.add_text_comment(PROJECT, 42, "t")

    def test_connector_errors_pass_through(self, work_items_client, mock_wit_client):
        mock_wit_client.add_comment.side_effect = AuthenticationError("expired")
        with pytest.raises(AuthenticationError):
            work_items_client.add_text_comment(PROJECT, 42, "t")


class TestDeleteComment:
    def test_removes_the_comment(self, work_items_client, mock_wit_client):
        assert work_items_client.delete_comment(PROJECT, 42, 50) is True
        mock_wit_client.delete_comment.assert_called_once_with(
            project=PROJECT, work_item_id=42, comment_id=50
        )

    @pytest.mark.parametrize(
        "error",
        [
            Exception("HTTP 404 Not Found"),
            ServiceError("The comment does not exist", ""),
            ServiceError("x", "CommentNotFoundException"),
        ],
    )
    def test_a_comment_already_gone_counts_as_removed(
        self, work_items_client, mock_wit_client, error
    ):
        mock_wit_client.delete_comment.side_effect = error
        assert work_items_client.delete_comment(PROJECT, 42, 50) is False

    def test_other_failures_become_api_errors(self, work_items_client, mock_wit_client):
        mock_wit_client.delete_comment.side_effect = ServiceError("forbidden", "Denied")
        with pytest.raises(APIError, match="Failed to remove comment 50"):
            work_items_client.delete_comment(PROJECT, 42, 50)

    def test_connector_errors_pass_through(self, work_items_client, mock_wit_client):
        mock_wit_client.delete_comment.side_effect = AuthenticationError("expired")
        with pytest.raises(AuthenticationError):
            work_items_client.delete_comment(PROJECT, 42, 50)


def test_the_connector_reaches_the_comment_calls(
    sample_settings, mock_connection, mock_wit_client
):
    connector = AzureDevOpsConnector(sample_settings)
    connector._client._connection = mock_connection
    mock_wit_client.add_comment.return_value = SimpleNamespace(id=7)
    assert connector.add_text_comment(PROJECT, 42, "t") == 7
    assert connector.delete_comment(PROJECT, 42, 7) is True
