"""Jira Cloud, Jira Data Center and Cloud tokens created with scopes.

Jira is a local HTTP server: the deployment is named, since a local address
is never an Atlassian-hosted one. Atlassian's gateway is the same server
under ``/ex/jira``, so the scoped-token fallback sends real requests.
"""

from __future__ import annotations

import base64
from typing import Any

import pytest
from runners.jira.connector_call import call

from src.connectors.jira import client as client_module
from src.connectors.jira.client import JiraClient, is_cloud_address
from src.connectors.jira.connector import JiraConnector
from src.connectors.jira.exceptions import (
    JiraAuthenticationError,
    JiraConfigurationError,
)
from src.connectors.jira.models import JiraUser

EMAIL = "ada@example.com"
TOKEN = "jira-token"
CLOUD_ID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"


def _issue(key: str, **fields: Any) -> dict[str, Any]:
    base = {
        "summary": f"Summary of {key}",
        "status": {"name": "Open", "id": "1", "statusCategory": {"key": "new"}},
        "issuetype": {"name": "Bug"},
        "project": {"key": key.split("-")[0]},
    }
    base.update(fields)
    return {"id": "100", "key": key, "fields": base}


@pytest.fixture
def gateway(fake_api, monkeypatch):
    monkeypatch.setattr(client_module, "GATEWAY_URL", f"{fake_api.url}/ex/jira")
    return f"/ex/jira/{CLOUD_ID}"


class TestDeployment:
    @pytest.mark.parametrize(
        ("url", "cloud"),
        [
            ("https://acme.atlassian.net", True),
            ("https://ACME.Atlassian.net/", True),
            ("https://acme.jira.com", True),
            ("https://jira.acme.com", False),
            ("https://atlassian.net.evil.example", False),
            ("not a url", False),
        ],
    )
    def test_cloud_addresses(self, url, cloud):
        assert is_cloud_address(url) is cloud

    def test_auto_picks_from_the_address(self):
        assert (
            JiraClient("https://acme.atlassian.net", EMAIL, TOKEN).api == "/rest/api/3"
        )
        on_premises = JiraClient("https://jira.acme.com", token=TOKEN)
        assert on_premises.deployment == "datacenter"
        assert on_premises.api == "/rest/api/2"

    def test_data_center_needs_no_email_but_cloud_does(self):
        JiraClient("https://jira.acme.com", token=TOKEN, deployment="datacenter")
        with pytest.raises(JiraConfigurationError, match="email"):
            JiraClient("https://jira.acme.com", token=TOKEN, deployment="cloud")

    def test_an_unknown_deployment_is_refused(self):
        with pytest.raises(JiraConfigurationError, match="Unknown Jira deployment"):
            JiraClient("https://jira.acme.com", EMAIL, TOKEN, deployment="mainframe")

    def test_from_env_without_email_on_data_center(self, fake_api, monkeypatch):
        fake_api.answer("GET", "/rest/api/2/myself", {"name": "ada"})
        monkeypatch.setenv("JIRA_URL", fake_api.url)
        monkeypatch.delenv("JIRA_EMAIL", raising=False)
        monkeypatch.setenv("JIRA_API_TOKEN", TOKEN)
        monkeypatch.delenv("JIRA_DEPLOYMENT", raising=False)

        assert JiraClient.from_env().deployment == "datacenter"

    def test_from_env_names_a_missing_cloud_email(self, monkeypatch):
        monkeypatch.setenv("JIRA_URL", "https://acme.atlassian.net")
        monkeypatch.delenv("JIRA_EMAIL", raising=False)
        monkeypatch.setenv("JIRA_API_TOKEN", TOKEN)

        with pytest.raises(JiraConfigurationError, match="JIRA_EMAIL"):
            JiraClient.from_env()

    def test_rich_text_is_adf_on_cloud_and_text_on_data_center(self):
        cloud = JiraClient("https://acme.atlassian.net", EMAIL, TOKEN)
        assert cloud.rich_text("Hi")["content"][0]["content"][0]["text"] == "Hi"
        assert JiraClient("https://jira.acme.com", token=TOKEN).rich_text("Hi") == "Hi"


class TestDataCenter:
    @pytest.fixture
    def client(self, fake_api) -> JiraClient:
        fake_api.answer("GET", "/rest/api/2/myself", {"name": "ada"})
        built = JiraClient(fake_api.url, token=TOKEN, deployment="datacenter")
        built.connect()
        return built

    def test_the_token_is_a_bearer_token(self, fake_api, client):
        assert fake_api.last("GET", "/rest/api/2/myself")["auth"] == f"Bearer {TOKEN}"

    def test_a_refused_token_names_the_personal_access_token(self, fake_api):
        fake_api.answer("GET", "/rest/api/2/myself", {}, status=401)
        built = JiraClient(fake_api.url, token=TOKEN, deployment="datacenter")

        with pytest.raises(JiraAuthenticationError, match="personal access token"):
            built.connect()
        assert not built.is_connected

    def test_search_pages_with_start_at_until_the_total(self, fake_api, client):
        fake_api.answer("GET", "/rest/api/2/field", [])
        fake_api.answer(
            "GET",
            "/rest/api/2/search",
            {"issues": [_issue("OPS-2"), _issue("OPS-1")], "total": 2, "startAt": 0},
        )

        issues = JiraConnector(client).search_issues("OPS", max_results=150)

        assert [i.key for i in issues] == ["OPS-2", "OPS-1"]
        query = fake_api.last("GET", "/rest/api/2/search")["query"]
        assert query["startAt"] == "0"
        assert query["maxResults"] == "100"
        assert len([s for s in fake_api.seen if s["path"] == "/rest/api/2/search"]) == 1

    def test_search_reads_the_next_page(self, fake_api, client):
        fake_api.answer("GET", "/rest/api/2/field", [])
        fake_api.answer(
            "GET", "/rest/api/2/search", {"issues": [_issue("OPS-9")], "total": 5}
        )

        issues = JiraConnector(client).search_issues("OPS", max_results=2)

        assert len(issues) == 2
        starts = [
            s["query"]["startAt"]
            for s in fake_api.seen
            if s["path"] == "/rest/api/2/search"
        ]
        assert starts == ["0", "1"]

    def test_writes_send_plain_text_and_a_user_name(self, fake_api, client):
        fake_api.answer("POST", "/rest/api/2/issue", {"key": "OPS-3"})
        fake_api.answer("GET", "/rest/api/2/issue/OPS-3", _issue("OPS-3"))
        fake_api.answer("GET", "/rest/api/2/field", [])
        fake_api.answer(
            "POST", "/rest/api/2/issue/OPS-3/comment", {"id": "1", "body": "Done"}
        )

        connector = JiraConnector(client)
        connector.create_issue(
            "OPS", "Broken", description="Steps", assignee_account_id="ada"
        )
        comment = connector.add_comment("OPS-3", "Done")

        fields = fake_api.last("POST", "/rest/api/2/issue")["json"]["fields"]
        assert fields["description"] == "Steps"
        assert fields["assignee"] == {"name": "ada"}
        assert fake_api.last("POST", "/rest/api/2/issue/OPS-3/comment")["json"] == {
            "body": "Done"
        }
        assert comment.body == "Done"

    def test_a_data_center_user_is_named_by_name(self):
        user = JiraUser.from_api_response({"name": "ada", "displayName": "Ada"})
        assert user is not None
        assert user.account_id == "ada"


class TestScopedToken:
    def test_a_refused_site_token_goes_through_the_gateway(self, fake_api, gateway):
        fake_api.answer("GET", "/rest/api/3/myself", {}, status=401)
        fake_api.answer("GET", "/_edge/tenant_info", {"cloudId": CLOUD_ID})
        fake_api.answer("GET", f"{gateway}/rest/api/3/myself", {"accountId": "me"})
        fake_api.answer(
            "GET", f"{gateway}/rest/api/3/project/WP", {"key": "WP", "name": "WP"}
        )

        built = JiraClient(fake_api.url, EMAIL, TOKEN, deployment="cloud")
        built.connect()

        assert built.cloud_id == CLOUD_ID
        assert built.get_connection_info()["gateway"] == "True"
        assert JiraConnector(built).get_project("WP").key == "WP"
        # The site's cloud id is read without the credentials.
        assert fake_api.last("GET", "/_edge/tenant_info")["auth"] is None
        expected = base64.b64encode(f"{EMAIL}:{TOKEN}".encode()).decode()
        assert (
            fake_api.last("GET", f"{gateway}/rest/api/3/myself")["auth"]
            == f"Basic {expected}"
        )

    def test_a_token_the_gateway_refuses_too_is_an_auth_failure(
        self, fake_api, gateway
    ):
        fake_api.answer("GET", "/rest/api/3/myself", {}, status=401)
        fake_api.answer("GET", "/_edge/tenant_info", {"cloudId": CLOUD_ID})
        fake_api.answer("GET", f"{gateway}/rest/api/3/myself", {}, status=401)

        built = JiraClient(fake_api.url, EMAIL, TOKEN, deployment="cloud")
        with pytest.raises(JiraAuthenticationError, match="email and API token"):
            built.connect()
        assert built.cloud_id is None
        assert built.base_url == fake_api.url

    @pytest.mark.parametrize(
        "tenant",
        [
            {"status": 404, "body": {}},
            {"status": 200, "body": {"cloudId": "../../evil"}},
            {"status": 200, "body": {"cloudId": 42}},
            {"status": 200, "body": ["not", "an", "object"]},
        ],
    )
    def test_no_usable_cloud_id_keeps_the_site(self, fake_api, gateway, tenant):
        fake_api.answer("GET", "/rest/api/3/myself", {}, status=401)
        fake_api.answer(
            "GET", "/_edge/tenant_info", tenant["body"], status=tenant["status"]
        )

        built = JiraClient(fake_api.url, EMAIL, TOKEN, deployment="cloud")
        with pytest.raises(JiraAuthenticationError):
            built.connect()
        assert not [s for s in fake_api.seen if s["path"].startswith("/ex/jira")]

    def test_an_unreachable_tenant_info_keeps_the_site(
        self, fake_api, gateway, monkeypatch
    ):
        import requests

        def broken(*_a, **_k):
            raise requests.exceptions.ConnectionError("down")

        fake_api.answer("GET", "/rest/api/3/myself", {}, status=401)
        monkeypatch.setattr(client_module.requests, "get", broken)
        built = JiraClient(fake_api.url, EMAIL, TOKEN, deployment="cloud")

        with pytest.raises(JiraAuthenticationError):
            built.connect()

    def test_a_known_cloud_id_starts_on_the_gateway(self, fake_api, gateway):
        fake_api.answer("GET", f"{gateway}/rest/api/3/myself", {"accountId": "me"})

        built = JiraClient(
            fake_api.url, EMAIL, TOKEN, deployment="cloud", cloud_id=CLOUD_ID
        )
        built.connect()

        assert built.base_url.endswith(gateway)
        assert not [s for s in fake_api.seen if s["path"] == "/rest/api/3/myself"]


class TestDownload:
    @pytest.fixture
    def client(self, fake_api) -> JiraClient:
        fake_api.answer("GET", "/rest/api/3/myself", {"accountId": "me"})
        built = JiraClient(fake_api.url, EMAIL, TOKEN, deployment="cloud")
        built.connect()
        return built

    def test_reads_an_attachment_on_the_site(self, fake_api, client):
        fake_api.answer_raw("GET", "/rest/api/3/attachment/content/1", b"PNG", 200)

        assert (
            client.download(f"{fake_api.url}/rest/api/3/attachment/content/1", 10)
            == b"PNG"
        )

    def test_a_link_elsewhere_is_not_followed(self, fake_api, client):
        assert client.download("https://evil.example/a.png", 10) is None
        assert client.download(f"{fake_api.url}.evil.example/a.png", 10) is None

    def test_too_large_or_refused_is_none(self, fake_api, client):
        fake_api.answer_raw("GET", "/big", b"x" * 20, 200)
        fake_api.answer_raw("GET", "/moved", b"", 302)

        assert client.download(f"{fake_api.url}/big", 10) is None
        assert client.download(f"{fake_api.url}/moved", 10) is None

    def test_a_transport_failure_is_none(self, fake_api, client, monkeypatch):
        import requests

        def broken(*_a, **_k):
            raise requests.exceptions.ConnectionError("down")

        monkeypatch.setattr(requests.Session, "get", broken)
        assert client.download(f"{fake_api.url}/a.png", 10) is None

    def test_a_site_link_goes_through_the_gateway(self, fake_api, gateway):
        fake_api.answer("GET", f"{gateway}/rest/api/3/myself", {"accountId": "me"})
        fake_api.answer_raw(
            "GET", f"{gateway}/rest/api/3/attachment/content/7", b"GIF", 200
        )
        built = JiraClient(
            fake_api.url, EMAIL, TOKEN, deployment="cloud", cloud_id=CLOUD_ID
        )
        built.connect()

        assert (
            built.download(f"{fake_api.url}/rest/api/3/attachment/content/7", 10)
            == b"GIF"
        )


class TestImageAttachmentsCall:
    @pytest.fixture
    def jira(self, fake_api, monkeypatch):
        fake_api.answer("GET", "/rest/api/2/myself", {"name": "ada"})
        monkeypatch.setenv("JIRA_URL", fake_api.url)
        monkeypatch.delenv("JIRA_EMAIL", raising=False)
        monkeypatch.setenv("JIRA_API_TOKEN", TOKEN)
        monkeypatch.setenv("JIRA_DEPLOYMENT", "datacenter")
        monkeypatch.delenv("JIRA_PROJECT_KEY", raising=False)
        monkeypatch.delenv("JIRA_CLOUD_ID", raising=False)
        return fake_api

    def _attachment(
        self, url: str, name: str, mime: str, size: int, path: str
    ) -> dict[str, Any]:
        return {
            "filename": name,
            "mimeType": mime,
            "size": size,
            "content": f"{url}{path}",
        }

    def test_images_on_this_jira_come_back_in_base64(self, jira):
        url = jira.url
        jira.answer(
            "GET",
            "/rest/api/2/issue/OPS-1",
            {
                "fields": {
                    "attachment": [
                        self._attachment(url, "shot.jpg", "image/jpg", 3, "/a/1"),
                        self._attachment(url, "notes.txt", "text/plain", 3, "/a/2"),
                        self._attachment(
                            url, "huge.png", "image/png", 6 * 1024 * 1024, "/a/3"
                        ),
                        {
                            "filename": "x.png",
                            "mimeType": "image/png",
                            "size": "?",
                            "content": f"{url}/a/4",
                        },
                        self._attachment(
                            "https://evil.example", "far.png", "image/png", 3, "/a/5"
                        ),
                        self._attachment(url, "gone.png", "image/png", 3, "/a/6"),
                        "not a record",
                    ]
                }
            },
        )
        jira.answer_raw("GET", "/a/1", b"JPG", 200)

        images = call("get_image_attachments", {"issue_key": "ops-1"})

        assert images == [
            {
                "filename": "shot.jpg",
                "mimeType": "image/jpeg",
                "size": 3,
                "data": base64.b64encode(b"JPG").decode(),
            }
        ]
        assert jira.last("GET", "/rest/api/2/issue/OPS-1")["query"] == {
            "fields": "attachment"
        }
        assert jira.last("GET", "/a/1")["auth"] == f"Bearer {TOKEN}"

    def test_at_most_ten_images(self, jira):
        url = jira.url
        records = [
            self._attachment(url, f"{n}.png", "image/png", 1, "/a/img")
            for n in range(12)
        ]
        jira.answer(
            "GET", "/rest/api/2/issue/OPS-2", {"fields": {"attachment": records}}
        )
        jira.answer_raw("GET", "/a/img", b"P", 200)

        assert len(call("get_image_attachments", {"issue_key": "OPS-2"})) == 10

    def test_no_attachment_field(self, jira):
        jira.answer("GET", "/rest/api/2/issue/OPS-3", {"fields": {}})

        assert call("get_image_attachments", {"issue_key": "OPS-3"}) == []

    def test_a_bad_deployment_value_falls_back_to_the_address(self, jira, monkeypatch):
        monkeypatch.setenv("JIRA_DEPLOYMENT", "mainframe")
        jira.answer("GET", "/rest/api/2/issue/OPS-4", {"fields": {"attachment": []}})

        assert call("get_image_attachments", {"issue_key": "OPS-4"}) == []


class TestEdges:
    def test_a_server_error_while_connecting(self, fake_api):
        fake_api.answer("GET", "/rest/api/2/myself", {}, status=500)
        built = JiraClient(fake_api.url, token=TOKEN, deployment="datacenter")

        with pytest.raises(Exception, match="Failed to connect to Jira"):
            built.connect()
        assert not built.is_connected

    def test_a_gateway_link_is_read_as_is(self, fake_api, gateway):
        fake_api.answer("GET", f"{gateway}/rest/api/3/myself", {"accountId": "me"})
        fake_api.answer_raw("GET", f"{gateway}/a/1", b"SVG", 200)
        built = JiraClient(
            fake_api.url, EMAIL, TOKEN, deployment="cloud", cloud_id=CLOUD_ID
        )
        built.connect()

        assert built.download(f"{built.base_url}/a/1", 10) == b"SVG"

    def test_connection_test_without_a_default_project(self, fake_api, monkeypatch):
        fake_api.answer("GET", "/rest/api/2/myself", {"name": "ada"})
        monkeypatch.setenv("JIRA_URL", fake_api.url)
        monkeypatch.setenv("JIRA_API_TOKEN", TOKEN)
        monkeypatch.setenv("JIRA_DEPLOYMENT", "datacenter")
        monkeypatch.delenv("JIRA_PROJECT_KEY", raising=False)
        monkeypatch.delenv("JIRA_CLOUD_ID", raising=False)

        assert call("test_connection", {}) == {
            "instanceUrl": fake_api.url,
            "projectKey": None,
        }

    def test_an_unknown_issue_has_its_code(self):
        from runners.jira.connector_call import _code_of

        from src.connectors.jira.exceptions import JiraIssueNotFoundError

        assert _code_of(JiraIssueNotFoundError("OPS-1")) == "JIRA_ISSUE_NOT_FOUND"
