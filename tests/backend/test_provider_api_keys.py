"""Testing a provider key, validating it, reading a provider's usage: on a fake network."""

from __future__ import annotations

import asyncio
import importlib

import httpx
import pytest

from tests.backend.provider_api_world import World, world  # noqa: F401  (fixture)

ANTHROPIC = "https://api.anthropic.com/v1/models"
OPENAI = "https://api.openai.com/v1/models"
GOOGLE = "https://generativelanguage.googleapis.com/v1/models"
WINDSURF = "https://server.codeium.com/api/v1/models"
CREDITS = "https://server.codeium.com/api/v1/GetTeamCreditBalance"
GET_USER = "https://server.codeium.com/exa.api_server_pb.ApiServerService/GetUser"


def _test_key(world: World, provider: str, **payload) -> dict:
    answer = world.client().post(f"/providers/test-key/{provider}", json=payload)
    assert answer.status_code == 200, answer.text
    return answer.json()


# ---------------------------------------------------------------------------
# /providers/test-key/{provider}
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("status", "ok"), [(200, True), (403, True), (401, False)])
def test_an_anthropic_key(world: World, status, ok):
    world.net.on("GET", ANTHROPIC, httpx.Response(status, text="nope"))

    answer = _test_key(world, "anthropic", api_key="sk-ant-1")

    assert answer["success"] is ok
    assert world.validated[("anthropic", "sk-ant-1")] is ok
    [request] = world.net.asked
    assert request.headers["x-api-key"] == "sk-ant-1"


def test_an_anthropic_key_when_the_network_fails(world: World):
    world.net.on("GET", ANTHROPIC, httpx.ConnectError("down"))
    assert _test_key(world, "claude", api_key="k")["success"] is False
    assert world.validated[("claude", "k")] is False


@pytest.mark.parametrize(("status", "ok"), [(200, True), (401, False)])
def test_an_openai_key(world: World, status, ok):
    world.net.on("GET", OPENAI, httpx.Response(status, text="bad key"))

    answer = _test_key(world, "openai", api_key="sk-1")

    assert answer["success"] is ok
    assert world.net.asked[0].headers["authorization"] == "Bearer sk-1"


def test_an_openai_key_when_the_network_fails(world: World):
    world.net.on("GET", OPENAI, httpx.ReadTimeout("slow"))
    assert _test_key(world, "openai", api_key="sk-1")["success"] is False
    assert world.validated[("openai", "sk-1")] is False


def test_an_openai_key_is_never_sent_elsewhere(world: World):
    answer = world.client().post(
        "/providers/test-key/openai",
        json={"api_key": "sk-1", "base_url": "https://evil.example/v1"},
    )
    assert answer.status_code == 400
    assert world.net.asked == []


@pytest.mark.parametrize(("status", "ok"), [(200, True), (400, False)])
def test_a_google_key(world: World, status, ok):
    world.net.on("GET", GOOGLE, httpx.Response(status))
    assert _test_key(world, "google", api_key="g-1")["success"] is ok
    assert world.net.asked[0].headers["x-goog-api-key"] == "g-1"


def test_a_google_key_when_the_network_fails(world: World):
    world.net.on("GET", GOOGLE, httpx.ConnectError("down"))
    assert _test_key(world, "google", api_key="g-1")["success"] is False


@pytest.mark.parametrize(
    ("provider", "url"),
    [
        ("mistral", "https://api.mistral.ai/v1/models"),
        ("deepseek", "https://api.deepseek.com/v1/models"),
        ("meta", "https://api.together.xyz/v1/models"),
        ("cursor", "https://api.cursor.com/v1/models"),
        ("grok", "https://api.x.ai/v1/models"),
    ],
)
def test_a_bearer_key_on_its_models_endpoint(world: World, provider, url):
    world.net.on("GET", url, httpx.Response(200))
    assert _test_key(world, provider, api_key="k-1")["success"] is True
    assert world.validated[(provider, "k-1")] is True


def test_a_bearer_provider_refuses_a_foreign_base_url(world: World):
    answer = _test_key(
        world, "mistral", api_key="k", base_url="https://evil.example/v1"
    )
    assert answer["success"] is False
    assert world.net.asked == []


def test_grok_reports_a_refused_validation(world: World, monkeypatch):
    def refuse(_provider, _url):
        raise ValueError("Hostname is not authorized")

    monkeypatch.setattr(world.module, "_validate_url_ssrf", refuse)
    assert _test_key(world, "grok", api_key="k")["success"] is False


def test_a_gateway_key_asks_the_account_endpoint(world: World):
    world.net.on("GET", "https://openrouter.ai/api/v1/key", httpx.Response(200))
    assert _test_key(world, "openrouter", api_key="sk-or-1")["success"] is True


@pytest.mark.parametrize(("status", "ok"), [(200, True), (404, True), (401, False)])
def test_a_windsurf_token(world: World, status, ok):
    world.net.on("GET", WINDSURF, httpx.Response(status))
    answer = _test_key(world, "windsurf", oauth_token="ws-1")
    assert answer["success"] is ok
    assert world.validated[("windsurf", "ws-1")] is ok


def test_a_windsurf_token_is_required(world: World):
    answer = _test_key(world, "windsurf")
    assert answer == {"success": False, "error": "OAuth token required for Windsurf"}


def test_a_windsurf_token_when_the_network_fails(world: World):
    world.net.on("GET", WINDSURF, httpx.ConnectError("down"))
    assert _test_key(world, "windsurf", api_key="ws-1")["success"] is False


class _Gh:
    """A stand-in for the `gh auth status` child process."""

    def __init__(self, output: bytes = b"", hang: bool = False, wait_fails=False):
        self.output = output
        self.hang = hang
        self.wait_fails = wait_fails
        self.killed = False

    async def communicate(self):
        if self.hang:
            raise TimeoutError
        return b"", self.output

    def kill(self):
        self.killed = True

    async def wait(self):
        if self.wait_fails:
            raise ProcessLookupError


def _gh(monkeypatch, proc: _Gh | Exception) -> list[tuple]:
    started: list[tuple] = []

    async def create_subprocess_exec(*args, **_kwargs):
        started.append(args)
        if isinstance(proc, Exception):
            raise proc
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", create_subprocess_exec)
    return started


def test_copilot_is_signed_in_through_gh(world: World, monkeypatch):
    started = _gh(monkeypatch, _Gh(b"Logged in to github.com account me"))
    assert _test_key(world, "copilot") == {"success": True, "method": "gh_cli"}
    assert started == [("gh", "auth", "status")]


def test_copilot_is_not_signed_in(world: World, monkeypatch):
    _gh(monkeypatch, _Gh(b"not logged in"))
    answer = _test_key(world, "copilot")
    assert answer["success"] is False
    assert "gh auth login" in answer["error"]


@pytest.mark.parametrize("wait_fails", [False, True])
def test_a_hanging_gh_is_killed(world: World, monkeypatch, wait_fails):
    proc = _Gh(hang=True, wait_fails=wait_fails)
    _gh(monkeypatch, proc)
    assert _test_key(world, "copilot") == {
        "success": False,
        "error": "GitHub CLI check timed out",
    }
    assert proc.killed


def test_copilot_without_gh(world: World, monkeypatch):
    _gh(monkeypatch, FileNotFoundError("gh"))
    assert _test_key(world, "copilot")["success"] is False


def test_a_local_server_is_probed_on_its_openai_endpoint_then_its_native_one(
    world: World,
):
    world.net.on("GET", "http://127.0.0.1:1234/v1/models", httpx.ConnectError("no"))
    world.net.on("GET", "http://127.0.0.1:1234/api/tags", httpx.Response(200))

    answer = _test_key(world, "lmstudio", base_url="http://127.0.0.1:1234/whatever")

    assert answer == {"success": True}
    assert [str(r.url) for r in world.net.asked] == [
        "http://127.0.0.1:1234/v1/models",
        "http://127.0.0.1:1234/api/tags",
    ]


def test_ollama_defaults_to_its_usual_port(world: World):
    world.net.on("GET", "http://localhost:11434/v1/models", httpx.Response(200))
    assert _test_key(world, "ollama") == {"success": True}


def test_a_local_https_server_without_a_port(world: World):
    world.net.on("GET", "https://localhost/v1/models", httpx.Response(200))
    assert _test_key(world, "local", base_url="https://localhost") == {"success": True}


def test_a_local_server_that_answers_nothing_useful(world: World):
    world.net.on("GET", "http://localhost:11434/v1/models", httpx.Response(404))
    world.net.on("GET", "http://localhost:11434/api/tags", httpx.Response(500))
    answer = _test_key(world, "ollama")
    assert answer["success"] is False
    assert "/api/tags" in answer["error"]


@pytest.mark.parametrize(
    "base_url",
    [
        "ftp://localhost:21",
        "http://10.0.0.5:11434",
        "http://localhost:99999",
    ],
)
def test_only_a_local_server_is_probed(world: World, base_url):
    answer = _test_key(world, "ollama", base_url=base_url)
    assert answer["success"] is False
    assert "Only local" in answer["error"]
    assert world.net.asked == []


def test_an_unreadable_local_url_falls_back_to_the_default(world: World):
    world.net.on("GET", "http://localhost:11434/v1/models", httpx.Response(200))
    assert _test_key(world, "ollama", base_url="http://[::1") == {"success": True}


def test_a_local_probe_that_breaks(world: World, monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("no client")

    monkeypatch.setattr(world.module.httpx, "AsyncClient", broken)
    answer = _test_key(world, "ollama")
    assert answer["success"] is False
    assert answer["error"].startswith("Local LLM server not reachable:")


def test_an_unknown_provider_cannot_be_tested(world: World):
    answer = _test_key(world, "nobody", api_key="k")
    assert answer["success"] is False
    assert "nobody" in answer["error"]


# ---------------------------------------------------------------------------
# /providers/validate/{provider}
# ---------------------------------------------------------------------------


def _validate(world: World, provider: str, key: str):
    return world.client().post(f"/providers/validate/{provider}", json={"api_key": key})


def test_a_provider_without_a_check_accepts_any_non_empty_key(world: World):
    assert _validate(world, "aws", "AKIA0").json() == {"status": "validated"}
    assert world.validated[("aws", "AKIA0")] is True
    assert _validate(world, "aws", "  ").status_code == 400


def test_a_checked_key_is_validated_by_its_provider(world: World):
    world.net.on("GET", OPENAI, httpx.Response(200))
    assert _validate(world, "openai", "sk-1").json() == {"status": "validated"}
    assert world.validated[("openai", "sk-1")] is True


def test_a_refused_key_is_not_validated(world: World):
    world.net.on("GET", OPENAI, httpx.Response(401))
    assert _validate(world, "openai", "sk-1").status_code == 400
    assert world.validated[("openai", "sk-1")] is False


def test_a_key_check_that_cannot_reach_its_provider(world: World):
    world.net.on("GET", OPENAI, httpx.ConnectError("down"))
    answer = _validate(world, "openai", "sk-1")
    assert answer.status_code == 400
    assert answer.json()["detail"].startswith("API key validation failed")


# ---------------------------------------------------------------------------
# /providers/usage/{provider}
# ---------------------------------------------------------------------------


def _usage(world: World, provider: str) -> dict:
    return world.client().get(f"/providers/usage/{provider}").json()


def test_openai_usage_needs_a_key(world: World, monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert "error" in _usage(world, "openai")


@pytest.mark.parametrize(
    ("answer", "field"),
    [
        (httpx.Response(200, json={"total": 3}), "usage"),
        (httpx.Response(403), "error"),
        (httpx.ConnectError("down"), "error"),
    ],
)
def test_openai_usage(world: World, monkeypatch, answer, field):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-1")
    world.net.on("GET", "https://api.openai.com/v1/organization/usage", answer)
    usage = _usage(world, "openai")
    assert field in usage
    assert usage["provider"] == "openai"


def _copilot_metrics(monkeypatch, metrics):
    module = importlib.import_module("core.copilot_usage")

    def get_copilot_usage_metrics():
        if isinstance(metrics, Exception):
            raise metrics
        return metrics

    monkeypatch.setattr(module, "get_copilot_usage_metrics", get_copilot_usage_metrics)


def test_copilot_usage_reports_a_metrics_error(world: World, monkeypatch):
    _copilot_metrics(monkeypatch, {"error": "NO_TOKEN"})
    usage = _usage(world, "copilot")
    assert usage["available"] is False
    assert usage["error"] == "NO_TOKEN"


def test_copilot_usage_of_personal_quotas(world: World, monkeypatch):
    _copilot_metrics(
        monkeypatch,
        {
            "scope": "personal-quotas",
            "plan": "pro",
            "sku": "copilot_pro",
            "premium_requests": {"used": 12, "entitlement": 300, "remaining": 288},
            "chat": None,
            "quota_reset_date": "2026-12-01",
        },
    )
    usage = _usage(world, "copilot")
    details = usage["copilotUsageDetails"]
    assert details["premiumRequestsUsed"] == 12
    assert details["premiumRequestsRemaining"] == 288
    assert details["chatUnlimited"] is False
    assert details["plan"] == "pro"
    assert usage["usage"]["quota_reset_date"] == "2026-12-01"


def test_copilot_usage_of_organization_metrics(world: World, monkeypatch):
    _copilot_metrics(monkeypatch, {"total_suggestions": 40, "total_acceptances": 10})
    usage = _usage(world, "copilot")
    assert usage["usage"]["level"] == "organization"
    assert usage["copilotUsageDetails"]["suggestions"] == 40


@pytest.mark.parametrize(
    ("error", "start"),
    [
        (ImportError("no module"), "Module Copilot non disponible"),
        (RuntimeError("boom"), "Erreur lors de la récupération"),
    ],
)
def test_copilot_usage_failures(world: World, monkeypatch, error, start):
    _copilot_metrics(monkeypatch, error)
    assert _usage(world, "copilot")["error"].startswith(start)


def test_windsurf_usage_needs_a_service_key(world: World, monkeypatch):
    monkeypatch.delenv("WINDSURF_API_KEY", raising=False)
    monkeypatch.delenv("CODEIUM_API_KEY", raising=False)
    assert "error" in _usage(world, "windsurf")


def test_windsurf_credits_with_the_key_in_the_body(world: World, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", "svc-1")
    world.net.on("POST", CREDITS, httpx.Response(200, json={"credits": 5}))
    usage = _usage(world, "windsurf")
    assert usage["usage"] == {"credits": 5}
    assert b"svc-1" in world.net.asked[0].content


def test_windsurf_credits_with_the_key_as_a_bearer(world: World, monkeypatch):
    monkeypatch.setenv("CODEIUM_API_KEY", "svc-1")
    world.net.on(
        "POST",
        CREDITS,
        httpx.Response(401),
        httpx.Response(200, json={"credits": 7}),
    )
    assert _usage(world, "windsurf")["usage"] == {"credits": 7}
    assert world.net.asked[1].headers["authorization"] == "Bearer svc-1"


def test_windsurf_key_checked_by_get_user_when_credits_are_closed(
    world: World, monkeypatch
):
    monkeypatch.setenv("WINDSURF_API_KEY", "svc-1")
    world.net.on("POST", CREDITS, httpx.Response(403))
    world.net.on("POST", GET_USER, httpx.Response(200, json={"name": "me"}))
    usage = _usage(world, "windsurf")
    assert usage["usage"]["user"] == {"name": "me"}


@pytest.mark.parametrize("get_user", [httpx.Response(401), httpx.ConnectError("down")])
def test_windsurf_usage_unavailable(world: World, monkeypatch, get_user):
    monkeypatch.setenv("WINDSURF_API_KEY", "svc-1")
    world.net.on("POST", CREDITS, httpx.Response(403, text="forbidden"))
    world.net.on("POST", GET_USER, get_user)
    usage = _usage(world, "windsurf")
    assert usage["status_code"] == 403
    assert "forbidden" in usage["error"]


def test_windsurf_usage_when_the_network_fails(world: World, monkeypatch):
    monkeypatch.setenv("WINDSURF_API_KEY", "svc-1")
    world.net.on("POST", CREDITS, httpx.ConnectError("down"))
    assert _usage(world, "windsurf")["error"].startswith(
        "Impossible de récupérer l'usage Windsurf"
    )


def test_usage_of_another_provider(world: World):
    assert "nobody" in _usage(world, "nobody")["error"]
