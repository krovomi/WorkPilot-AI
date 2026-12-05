"""Jira HTTP client for Jira Cloud and Jira Data Center / Server.

Jira Cloud is read through REST API v3 with HTTP Basic (account e-mail + API
token). A token created *with scopes* only works through Atlassian's gateway,
``https://api.atlassian.com/ex/jira/{cloudId}``: when the site refuses the
token, the client asks the site for its cloud id (``/_edge/tenant_info``, no
credential sent) and tries the gateway once. Jira Data Center and Server are
read through REST API v2 with a personal access token as a Bearer token.

Every error maps to the exceptions of ``exceptions.py``.

Example:
    >>> from src.connectors.jira.client import JiraClient
    >>> client = JiraClient(base_url="https://your-org.atlassian.net", email="user@example.com", token="xxx")
    >>> client.connect()
    >>> projects = client.get(f"{client.api}/project")
"""

import logging
import os
from typing import Any
from urllib.parse import urlparse

import requests

from src.connectors.jira.exceptions import (
    JiraAPIError,
    JiraAuthenticationError,
    JiraConfigurationError,
    JiraIssueNotFoundError,
    JiraProjectNotFoundError,
)

logger = logging.getLogger(__name__)

#: Where a token created with scopes reaches a Jira Cloud site.
GATEWAY_URL = "https://api.atlassian.com/ex/jira"

#: ``cloud`` (Jira Cloud), ``datacenter`` (Data Center or Server), ``auto``
#: (Cloud for an Atlassian-hosted address, Data Center otherwise).
DEPLOYMENTS = ("auto", "cloud", "datacenter")

_CLOUD_HOST_SUFFIXES = (".atlassian.net", ".jira.com", ".jira-dev.com")


def is_cloud_address(url: str) -> bool:
    """Whether an address is a site Atlassian hosts (Jira Cloud)."""
    host = (urlparse(url).hostname or "").lower()
    return host.endswith(_CLOUD_HOST_SUFFIXES)


class JiraClient:
    """HTTP client for authenticated access to the Jira REST API.

    Attributes:
        site_url: The Jira site the person opens in a browser.
        base_url: Where requests go: the site, or Atlassian's gateway for a
            Cloud token created with scopes.
        deployment: ``cloud`` or ``datacenter``.
        api: The REST API prefix, ``/rest/api/3`` (Cloud) or ``/rest/api/2``
            (Data Center).
    """

    def __init__(
        self,
        base_url: str,
        email: str = "",
        token: str = "",
        deployment: str = "auto",
        cloud_id: str | None = None,
    ) -> None:
        """Initialize the Jira client.

        Args:
            base_url: The Jira site URL (``https://your-org.atlassian.net`` or
                ``https://jira.example.com``).
            email: The Atlassian account e-mail (Jira Cloud only).
            token: An API token (Cloud) or a personal access token (Data Center).
            deployment: ``cloud``, ``datacenter`` or ``auto``.
            cloud_id: The site's cloud id, when known: requests then go
                through the gateway from the start.

        Raises:
            JiraConfigurationError: If a value the deployment needs is missing.
        """
        if not base_url:
            raise JiraConfigurationError(
                "Jira base URL is required. Set the JIRA_URL environment variable."
            )
        if deployment not in DEPLOYMENTS:
            raise JiraConfigurationError(f"Unknown Jira deployment: {deployment}")
        if deployment == "auto":
            deployment = "cloud" if is_cloud_address(base_url) else "datacenter"
        if deployment == "cloud" and not email:
            raise JiraConfigurationError(
                "Jira email is required. Set the JIRA_EMAIL environment variable."
            )
        if not token:
            raise JiraConfigurationError(
                "Jira API token is required. "
                "Set the JIRA_API_TOKEN environment variable."
            )

        self.site_url = base_url.rstrip("/")
        self.deployment = deployment
        self.api = "/rest/api/3" if deployment == "cloud" else "/rest/api/2"
        self.cloud_id = cloud_id or None
        self.base_url = (
            f"{GATEWAY_URL}/{self.cloud_id}" if self.cloud_id else self.site_url
        )
        self._email = email
        self._token = token
        self._session: requests.Session | None = None
        self._connected = False

    @classmethod
    def from_env(cls) -> "JiraClient":
        """Create a JiraClient from environment variables and connect.

        Reads ``JIRA_URL``, ``JIRA_EMAIL``, ``JIRA_API_TOKEN``, and optionally
        ``JIRA_DEPLOYMENT`` and ``JIRA_CLOUD_ID``.

        Raises:
            JiraConfigurationError: If required env vars are missing.
            JiraAuthenticationError: If authentication fails.
        """
        base_url = os.getenv("JIRA_URL", "")
        email = os.getenv("JIRA_EMAIL", "")
        token = os.getenv("JIRA_API_TOKEN", "")
        deployment = os.getenv("JIRA_DEPLOYMENT", "") or "auto"

        missing = []
        if not base_url:
            missing.append("JIRA_URL")
        if not token:
            missing.append("JIRA_API_TOKEN")
        cloud = deployment == "cloud" or (
            deployment == "auto" and is_cloud_address(base_url)
        )
        if cloud and not email:
            missing.append("JIRA_EMAIL")

        if missing:
            raise JiraConfigurationError(
                f"Missing required environment variables: {', '.join(missing)}. "
                "See .env.example for configuration details."
            )

        client = cls(
            base_url=base_url,
            email=email,
            token=token,
            deployment=deployment,
            cloud_id=os.getenv("JIRA_CLOUD_ID") or None,
        )
        client.connect()
        return client

    def _new_session(self) -> requests.Session:
        session = requests.Session()
        if self.deployment == "cloud":
            session.auth = (self._email, self._token)
        else:
            session.headers["Authorization"] = f"Bearer {self._token}"
        session.headers.update(
            {
                "Accept": "application/json",
                "Content-Type": "application/json",
            }
        )
        return session

    def _myself(self, session: requests.Session) -> requests.Response:
        try:
            return session.get(f"{self.base_url}{self.api}/myself", timeout=10)
        except requests.exceptions.ConnectionError as exc:
            raise JiraAPIError(
                f"Cannot connect to Jira at '{self.site_url}': {exc}"
            ) from exc
        except requests.exceptions.RequestException as exc:
            raise JiraAPIError(f"Failed to connect to Jira: {exc}") from exc

    def _site_cloud_id(self) -> str | None:
        """The cloud id a Jira Cloud site gives without credentials, or None."""
        try:
            response = requests.get(
                f"{self.site_url}/_edge/tenant_info",
                headers={"Accept": "application/json"},
                timeout=10,
                allow_redirects=False,
            )
            if response.status_code != 200:
                return None
            cloud_id = response.json().get("cloudId")
        except (requests.exceptions.RequestException, ValueError, AttributeError):
            return None
        if isinstance(cloud_id, str) and cloud_id.replace("-", "").isalnum():
            return cloud_id
        return None

    def connect(self) -> None:
        """Establish an authenticated session with Jira.

        Checks the credentials on ``{api}/myself``. On Jira Cloud, a token the
        site refuses is tried once through Atlassian's gateway (a token
        created with scopes only works there).

        Raises:
            JiraAuthenticationError: If the credentials are invalid.
            JiraAPIError: If the server is unreachable.
        """
        logger.info("Connecting to Jira at %s", self.site_url)

        session = self._new_session()
        response = self._myself(session)
        if (
            response.status_code == 401
            and self.deployment == "cloud"
            and self.cloud_id is None
        ):
            cloud_id = self._site_cloud_id()
            if cloud_id:
                logger.info("Trying the Atlassian gateway for a scoped token.")
                self.cloud_id = cloud_id
                self.base_url = f"{GATEWAY_URL}/{cloud_id}"
                response = self._myself(session)
                if response.status_code in (401, 403):
                    self.cloud_id = None
                    self.base_url = self.site_url

        if response.status_code == 401:
            session.close()
            raise JiraAuthenticationError(
                "Authentication failed. Verify that your Jira email "
                "and API token are valid."
                if self.deployment == "cloud"
                else "Authentication failed. Verify that your Jira personal "
                "access token is valid."
            )
        if response.status_code == 403:
            session.close()
            raise JiraAuthenticationError(
                "Authorization failed. Your Jira API token lacks "
                "the required permissions."
            )
        try:
            response.raise_for_status()
        except requests.exceptions.RequestException as exc:
            session.close()
            raise JiraAPIError(f"Failed to connect to Jira: {exc}") from exc

        self._session = session
        self._connected = True
        logger.info("Successfully connected to Jira.")

    def rich_text(self, text: str) -> Any:
        """A text field's value: an ADF document on Cloud (v3), the text on Data Center (v2)."""
        if self.api == "/rest/api/2":
            return text
        return {
            "type": "doc",
            "version": 1,
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": text}]}
            ],
        }

    def download(self, url: str, max_bytes: int, timeout: int = 30) -> bytes | None:
        """The bytes at ``url`` on this Jira, or None when they are elsewhere,
        refused or larger than ``max_bytes``.

        A Cloud attachment link names the site: with a scoped token it is
        read through the gateway. A link to any other host is never followed
        with the credentials.
        """
        self._ensure_connected()
        if url.startswith(f"{self.base_url}/"):
            pass
        elif url.startswith(f"{self.site_url}/"):
            url = f"{self.base_url}{url[len(self.site_url) :]}"
        else:
            return None
        try:
            response = self._session.get(  # type: ignore[union-attr]
                url,
                timeout=timeout,
                stream=True,
                allow_redirects=False,
                headers={"Accept": "*/*"},
            )
            if response.status_code != 200:
                return None
            data = b""
            for chunk in response.iter_content(65536):
                data += chunk
                if len(data) > max_bytes:
                    return None
            return data
        except requests.exceptions.RequestException:
            return None

    @property
    def is_connected(self) -> bool:
        """Check whether the client has an active session."""
        return self._connected and self._session is not None

    def _ensure_connected(self) -> None:
        """Verify that a connection has been established.

        Raises:
            JiraConfigurationError: If connect() has not been called.
        """
        if not self.is_connected:
            raise JiraConfigurationError("Not connected to Jira. Call connect() first.")

    def _handle_error_response(
        self,
        response: requests.Response,
        endpoint: str,
    ) -> None:
        """Map HTTP error responses to appropriate exceptions.

        Args:
            response: The HTTP response object.
            endpoint: The API endpoint for context.

        Raises:
            JiraAuthenticationError: For HTTP 401/403.
            JiraProjectNotFoundError: For HTTP 404 on project endpoints.
            JiraIssueNotFoundError: For HTTP 404 on issue endpoints.
            JiraAPIError: For other HTTP errors.
        """
        if response.status_code in (401, 403):
            raise JiraAuthenticationError(
                f"Authentication failed for {endpoint}. "
                "Verify your credentials have the required permissions."
            )

        if response.status_code == 404:
            if "/project/" in endpoint:
                key = endpoint.split("/project/")[-1].split("/")[0]
                raise JiraProjectNotFoundError(key)
            if "/issue/" in endpoint:
                key = endpoint.split("/issue/")[-1].split("/")[0]
                raise JiraIssueNotFoundError(key)
            raise JiraAPIError(f"Resource not found: {endpoint}", status_code=404)

        if response.status_code >= 400:
            error_body = ""
            try:
                error_data = response.json()
                messages = error_data.get("errorMessages", [])
                errors = error_data.get("errors", {})
                parts = list(messages)
                parts.extend(f"{k}: {v}" for k, v in errors.items())
                error_body = "; ".join(parts)
            except Exception:
                error_body = response.text[:500]

            raise JiraAPIError(
                f"{endpoint}: {error_body or response.reason}",
                status_code=response.status_code,
            )

    def get(
        self,
        endpoint: str,
        params: dict[str, Any] | None = None,
        timeout: int = 30,
    ) -> dict[str, Any]:
        """Make an authenticated GET request to the Jira API.

        Args:
            endpoint: The API endpoint path (e.g., ``'/rest/api/3/project'``).
            params: Optional query parameters.
            timeout: Request timeout in seconds.

        Returns:
            The parsed JSON response as a dictionary or list.

        Raises:
            JiraAuthenticationError: If credentials are invalid.
            JiraAPIError: For HTTP errors.
            JiraConfigurationError: If not connected.
        """
        self._ensure_connected()

        url = f"{self.base_url}{endpoint}"
        logger.debug("GET %s params=%s", url, params)

        try:
            response = self._session.get(  # type: ignore[union-attr]
                url,
                params=params,
                timeout=timeout,
            )
        except requests.exceptions.RequestException as exc:
            raise JiraAPIError(f"Request to {endpoint} failed: {exc}") from exc

        self._handle_error_response(response, endpoint)

        if not response.content:
            return {}

        return response.json()

    def post(
        self,
        endpoint: str,
        json_data: dict[str, Any] | None = None,
        timeout: int = 30,
    ) -> dict[str, Any]:
        """Make an authenticated POST request to the Jira API.

        Args:
            endpoint: The API endpoint path.
            json_data: Request body as a dictionary.
            timeout: Request timeout in seconds.

        Returns:
            The parsed JSON response as a dictionary.

        Raises:
            JiraAuthenticationError: If credentials are invalid.
            JiraAPIError: For HTTP errors.
            JiraConfigurationError: If not connected.
        """
        self._ensure_connected()

        url = f"{self.base_url}{endpoint}"
        logger.debug("POST %s", url)

        try:
            response = self._session.post(  # type: ignore[union-attr]
                url,
                json=json_data,
                timeout=timeout,
            )
        except requests.exceptions.RequestException as exc:
            raise JiraAPIError(f"Request to {endpoint} failed: {exc}") from exc

        self._handle_error_response(response, endpoint)

        if not response.content:
            return {}

        return response.json()

    def put(
        self,
        endpoint: str,
        json_data: dict[str, Any] | None = None,
        timeout: int = 30,
    ) -> dict[str, Any]:
        """Make an authenticated PUT request to the Jira API.

        Args:
            endpoint: The API endpoint path.
            json_data: Request body as a dictionary.
            timeout: Request timeout in seconds.

        Returns:
            The parsed JSON response as a dictionary.

        Raises:
            JiraAuthenticationError: If credentials are invalid.
            JiraAPIError: For HTTP errors.
            JiraConfigurationError: If not connected.
        """
        self._ensure_connected()

        url = f"{self.base_url}{endpoint}"
        logger.debug("PUT %s", url)

        try:
            response = self._session.put(  # type: ignore[union-attr]
                url,
                json=json_data,
                timeout=timeout,
            )
        except requests.exceptions.RequestException as exc:
            raise JiraAPIError(f"Request to {endpoint} failed: {exc}") from exc

        self._handle_error_response(response, endpoint)

        if not response.content:
            return {}

        return response.json()

    def delete(self, endpoint: str, timeout: int = 30) -> None:
        """Make an authenticated DELETE request to the Jira API.

        Raises:
            JiraIssueNotFoundError: For HTTP 404 on an issue endpoint.
            JiraAuthenticationError: If credentials are invalid.
            JiraAPIError: For other HTTP errors.
            JiraConfigurationError: If not connected.
        """
        self._ensure_connected()

        url = f"{self.base_url}{endpoint}"
        logger.debug("DELETE %s", url)

        try:
            response = self._session.delete(  # type: ignore[union-attr]
                url,
                timeout=timeout,
            )
        except requests.exceptions.RequestException as exc:
            raise JiraAPIError(f"Request to {endpoint} failed: {exc}") from exc

        self._handle_error_response(response, endpoint)

    def disconnect(self) -> None:
        """Close the HTTP session.

        Resets the client to a disconnected state.
        """
        if self._session:
            self._session.close()
        self._session = None
        self._connected = False
        logger.info("Disconnected from Jira.")

    def get_connection_info(self) -> dict[str, str]:
        """Get information about the current connection.

        Returns:
            A dictionary with connection details.
        """
        return {
            "base_url": self.site_url,
            "email": self._email,
            "connected": str(self.is_connected),
            "deployment": self.deployment,
            "gateway": str(self.cloud_id is not None),
        }
