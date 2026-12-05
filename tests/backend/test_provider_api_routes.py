"""The local provider API, route by route, on a fake network.

Replaces the old tests/test_provider_api.py, which talked to a backend on
localhost:9000 and was skipped whenever none ran (every CI run).
"""

from __future__ import annotations

import importlib
import json
import os
import socket
import subprocess
from pathlib import Path

import httpx
import pytest

from tests.backend.provider_api_world import World, world  # noqa: F401  (fixture)

_SHIPPED = Path(__file__).resolve().parents[2] / "config" / "configured_providers.json"

_PROVIDER_ENV = (
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_API_KEY",
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "GOOGLE_API_KEY",
    "MISTRAL_API_KEY",
    "MISTRAL_BASE_URL",
    "DEEPSEEK_API_KEY",
    "DEEPSEEK_BASE_URL",
    "GROK_API_KEY",
    "META_API_KEY",
    "META_BASE_URL",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_DEFAULT_REGION",
    "OLLAMA_BASE_URL",
    "WINDSURF_API_KEY",
    "WINDSURF_OAUTH_TOKEN",
    "CODEIUM_API_KEY",
    "CURSOR_API_KEY",
    "CURSOR_BASE_URL",
    "OPENROUTER_API_KEY",
    "COPILOT_API_KEY",
)


@pytest.fixture(autouse=True)
def _no_provider_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _PROVIDER_ENV:
        monkeypatch.delenv(name, raising=False)


# ---------------------------------------------------------------------------
# Which providers the environment configures
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("name", "env", "expected"),
    [
        (
            "openai",
            {"OPENAI_API_KEY": "sk-1"},
            {"api_key": "sk-1", "base_url": "https://api.openai.com/v1"},
        ),
        ("google", {"GOOGLE_API_KEY": "g-1"}, {"api_key": "g-1"}),
        (
            "mistral",
            {"MISTRAL_API_KEY": "m-1", "MISTRAL_BASE_URL": "https://m.example/v1"},
            {"api_key": "m-1", "base_url": "https://m.example/v1"},
        ),
        (
            "deepseek",
            {"DEEPSEEK_API_KEY": "d-1"},
            {"api_key": "d-1", "base_url": "https://api.deepseek.com/v1"},
        ),
        ("grok", {"GROK_API_KEY": "x-1"}, {"api_key": "x-1"}),
        (
            "meta",
            {"META_API_KEY": "t-1"},
            {"api_key": "t-1", "base_url": "https://api.together.xyz/v1"},
        ),
        (
            "aws",
            {
                "AWS_ACCESS_KEY_ID": "AKIA0",
                "AWS_SECRET_ACCESS_KEY": "s3cr3t",
                "AWS_DEFAULT_REGION": "eu-west-3",
            },
            {"api_key": "AKIA0", "secret_key": "s3cr3t", "region": "eu-west-3"},
        ),
        (
            "windsurf",
            {"CODEIUM_API_KEY": "c-1"},
            {"api_key": "c-1", "model": "swe-1.6-fast"},
        ),
        (
            "cursor",
            {"CURSOR_API_KEY": "cu-1"},
            {
                "api_key": "cu-1",
                "model": "cursor-default",
                "base_url": "https://api.cursor.com/v1",
            },
        ),
        ("claude", {"ANTHROPIC_API_KEY": "sk-ant-1"}, {"api_key": "sk-ant-1"}),
    ],
)
def test_a_provider_key_in_the_environment_is_its_config(
    world: World, monkeypatch, name, env, expected
):
    for key, value in env.items():
        monkeypatch.setenv(key, value)

    config = world.module.get_env_provider_config(name)

    assert config is not None
    assert expected.items() <= config.items()
    assert config.get("model")


@pytest.mark.parametrize(
    ("name", "env", "model"),
    [
        ("anthropic", {"ANTHROPIC_API_KEY": "k"}, "claude-opus-4-7"),
        ("openai", {"OPENAI_API_KEY": "k"}, "gpt-5.5"),
        ("google", {"GOOGLE_API_KEY": "k"}, "gemini-3.1-pro-preview"),
        ("mistral", {"MISTRAL_API_KEY": "k"}, "mistral-large-2512"),
        ("deepseek", {"DEEPSEEK_API_KEY": "k"}, "deepseek-flash"),
        ("grok", {"GROK_API_KEY": "k"}, "grok-4.3"),
        ("meta", {"META_API_KEY": "k"}, "meta-llama/llama-4-scout"),
        (
            "aws",
            {"AWS_ACCESS_KEY_ID": "a", "AWS_SECRET_ACCESS_KEY": "s"},
            "anthropic.claude-opus-4-7",
        ),
    ],
)
def test_a_provider_without_a_registry_default_gets_its_fallback_model(
    world: World, monkeypatch, name, env, model
):
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(world.module, "get_default", lambda _provider: None)

    assert world.module.get_env_provider_config(name)["model"] == model


def test_claude_falls_back_to_the_system_token(world: World, monkeypatch):
    llm_config = importlib.import_module("src.connectors.llm_config")
    monkeypatch.setattr(llm_config, "get_claude_token_from_system", lambda: "oauth-1")

    assert world.module.get_env_provider_config("claude")["api_key"] == "oauth-1"
    assert world.module._get_anthropic_token() == "oauth-1"


@pytest.mark.parametrize(
    "name", ["claude", "openai", "aws", "windsurf", "cursor", "nobody", "copilot"]
)
def test_a_provider_with_nothing_configured_has_no_config(
    world: World, monkeypatch, name
):
    monkeypatch.setattr(world.module, "_check_copilot_gh_auth", lambda: False)
    assert world.module.get_env_provider_config(name) is None


def test_aws_needs_both_halves_of_its_key(world: World, monkeypatch):
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "AKIA0")
    assert world.module.get_env_provider_config("aws") is None


def test_copilot_is_configured_when_gh_is_signed_in(world: World, monkeypatch):
    monkeypatch.setattr(world.module, "_check_copilot_gh_auth", lambda: True)
    assert world.module.get_env_provider_config("copilot") == {
        "authenticated": True,
        "model": "gpt-4o",
    }


@pytest.mark.parametrize(
    ("output", "expected"),
    [("✓ Logged in to github.com account me", True), ("You are not logged in", False)],
)
def test_the_gh_check_reads_gh_auth_status(world: World, monkeypatch, output, expected):
    ran: list[list[str]] = []

    def run(args, **_kwargs):
        ran.append(args)
        return subprocess.CompletedProcess(args, 0, stdout="", stderr=output)

    monkeypatch.setattr(subprocess, "run", run)

    assert world.module._check_copilot_gh_auth() is expected
    assert ran == [["gh", "auth", "status"]]


def test_the_gh_check_is_false_when_gh_cannot_run(world: World, monkeypatch):
    def run(*_args, **_kwargs):
        raise FileNotFoundError("gh")

    monkeypatch.setattr(subprocess, "run", run)
    assert world.module._check_copilot_gh_auth() is False


class _Answer:
    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def test_ollama_is_configured_when_its_server_answers(world: World, monkeypatch):
    import urllib.request

    opened: list[str] = []

    def urlopen(request, timeout):
        opened.append(request.full_url)
        return _Answer()

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setenv("OLLAMA_BASE_URL", "http://127.0.0.1:11500")

    assert world.module.get_env_provider_config("ollama") == {
        "model": "llama3.3",
        "base_url": "http://127.0.0.1:11500",
    }
    assert opened == ["http://127.0.0.1:11500/api/tags"]


def test_ollama_is_not_configured_when_its_server_is_down(world: World, monkeypatch):
    import urllib.request

    def urlopen(_request, timeout):
        raise OSError("connection refused")

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    assert world.module.get_env_provider_config("ollama") is None


@pytest.mark.parametrize("url", ["file:///etc/passwd", "http://[::1"])
def test_ollama_is_never_probed_at_an_odd_url(world: World, monkeypatch, url):
    import urllib.request

    def urlopen(*_args, **_kwargs):  # pragma: no cover - the point is it is not called
        raise AssertionError("probed")

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setenv("OLLAMA_BASE_URL", url)
    assert world.module.get_env_provider_config("ollama") is None


# ---------------------------------------------------------------------------
# /providers/{provider}/status and /providers
# ---------------------------------------------------------------------------


def test_status_of_an_unconfigured_provider(world: World):
    answer = world.client().get("/providers/nobody/status").json()
    assert answer == {"available": False, "authenticated": False}


def test_status_of_a_configured_provider(world: World, monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-1")
    answer = world.client().get("/providers/openai/status").json()
    assert answer == {"available": True, "authenticated": True}


@pytest.mark.parametrize(("token", "signed_in"), [("tok", True), ("  ", False)])
def test_windsurf_status_says_whether_its_oauth_token_is_set(
    world: World, monkeypatch, token, signed_in
):
    monkeypatch.setenv("WINDSURF_API_KEY", "service-key")
    monkeypatch.setenv("WINDSURF_OAUTH_TOKEN", token)
    answer = world.client().get("/providers/windsurf/status").json()
    assert answer == {"available": True, "authenticated": signed_in, "oauth": True}


def test_status_reports_a_failing_check_without_its_detail(world: World, monkeypatch):
    def broken(_name):
        raise RuntimeError("/home/me/secret path")

    monkeypatch.setattr(world.module, "get_env_provider_config", broken)
    answer = world.client().get("/providers/openai/status").json()
    assert answer["available"] is False
    assert "secret" not in answer["error"]


def _without_configured_file(monkeypatch: pytest.MonkeyPatch) -> None:
    real_exists = os.path.exists

    def exists(path):
        if str(path).endswith("configured_providers.json"):
            return False
        return real_exists(path)

    monkeypatch.setattr(os.path, "exists", exists)


def test_providers_without_the_shipped_list_fall_back_to_the_built_in_one(
    world: World, monkeypatch
):
    _without_configured_file(monkeypatch)
    monkeypatch.setenv("OPENAI_API_KEY", "sk-1")
    monkeypatch.setenv("CLAUDE_API_KEY", "sk-ant-1")

    answer = world.module.get_providers()

    names = [p["name"] for p in answer["providers"]]
    assert names[:3] == ["anthropic", "openai", "google"]
    assert "ollama" in names
    assert answer["status"]["anthropic"] is True
    assert answer["status"]["openai"] is True
    assert answer["status"]["google"] is False


def test_providers_reads_the_shipped_list_and_the_saved_keys(world: World, monkeypatch):
    world.module.save_provider_config("mistral", {"api_key": "m-1"})
    world.module.save_provider_config("windsurf", {"oauth_token": "ws-tok"})
    world.module.save_provider_config("aws", {"api_key": "  "})
    world.validated[("mistral", "m-1")] = True
    world.validated[("windsurf", "ws-tok")] = True
    monkeypatch.setenv("GROK_API_KEY", "x-1")
    monkeypatch.setattr(world.module, "_check_copilot_gh_auth", lambda: True)

    answer = world.client().get("/providers").json()

    status = answer["status"]
    assert [p["name"] for p in answer["providers"]] == [
        p["name"] for p in json.loads(_SHIPPED.read_text(encoding="utf-8"))["providers"]
    ]
    assert status["mistral"] is True
    assert status["windsurf"] is True
    assert status["aws"] is False
    assert status["grok"] is True
    assert status["copilot"] is True
    assert status["anthropic"] is False
    assert status["openai"] is False


def test_providers_counts_a_saved_claude_key(world: World):
    world.module.save_provider_config("anthropic", {"oauth_token": "o-1"})
    assert world.client().get("/providers").json()["status"]["anthropic"] is True


def test_an_unvalidated_saved_key_does_not_count(world: World):
    world.module.save_provider_config("mistral", {"api_key": "m-1"})
    assert world.client().get("/providers").json()["status"]["mistral"] is False


def test_windsurf_reads_its_env_oauth_token(world: World, monkeypatch):
    monkeypatch.setenv("WINDSURF_OAUTH_TOKEN", "tok")
    assert world.client().get("/providers").json()["status"]["windsurf"] is True


# ---------------------------------------------------------------------------
# Saved provider configs, selection
# ---------------------------------------------------------------------------


def test_a_saved_config_can_be_read_listed_and_deleted(world: World):
    client = world.client()

    assert client.post("/providers/config/mistral", json={"api_key": "m-1"}).json() == {
        "status": "ok"
    }
    assert client.get("/providers/config/mistral").json()["api_key"] == "m-1"
    assert "mistral" in client.get("/providers/configs").json()["configs"]
    assert client.delete("/providers/config/mistral").json() == {"status": "deleted"}
    assert client.get("/providers/config/mistral").status_code == 404


def test_an_env_key_is_a_config_too(world: World, monkeypatch):
    monkeypatch.setenv("GROK_API_KEY", "x-1")
    assert world.client().get("/providers/config/grok").json()["api_key"] == "x-1"


def test_the_config_routes_are_off_in_server_mode(world: World, monkeypatch):
    monkeypatch.setattr(world.module, "_server_mode_active", lambda: True)
    client = world.client()
    assert client.get("/providers/configs").status_code == 403
    assert client.post("/providers/select?provider=openai").status_code == 403


def test_selecting_a_provider(world: World, monkeypatch):
    chosen: list[str] = []
    monkeypatch.setattr(
        world.module.provider_selection, "select_provider", chosen.append
    )
    monkeypatch.setattr(
        world.module.provider_selection,
        "get_selected_provider",
        lambda: chosen[-1] if chosen else None,
    )
    client = world.client()

    assert client.post("/providers/select?provider=openai").json() == {
        "selected": "openai"
    }
    assert client.get("/providers/selected").json() == {"selected": "openai"}


# ---------------------------------------------------------------------------
# Model lists, capabilities
# ---------------------------------------------------------------------------


def test_the_model_lists_come_from_the_catalog(world: World, monkeypatch):
    catalog = importlib.import_module("provider_models_catalog")
    asked: list[tuple[str, bool]] = []

    def list_models(provider, force_refresh=False):
        asked.append((provider, force_refresh))
        return {"provider": provider, "models": [{"value": "m1"}, {"value": "m2"}]}

    monkeypatch.setattr(catalog, "list_models", list_models)
    client = world.client()

    assert client.get("/providers/models/openai?refresh=true").json() == {
        "models": ["m1", "m2"],
        "provider": "openai",
    }
    assert client.get("/providers/models/openai/catalog").json()["models"][0] == {
        "value": "m1"
    }
    assert asked == [("openai", True), ("openai", False)]


@pytest.mark.parametrize(
    ("error", "status"),
    [(ValueError("bad"), 400), (httpx.ConnectError("down"), 502), (None, 200)],
)
def test_the_ollama_library_search(world: World, monkeypatch, error, status):
    catalog = importlib.import_module("official_ollama_catalog")

    def search_models(q):
        if error is not None:
            raise error
        return [f"{q}:latest"]

    monkeypatch.setattr(catalog, "search_models", search_models)
    answer = world.client().get("/providers/ollama/library/search?q=qwen")

    assert answer.status_code == status
    if status == 200:
        assert answer.json()["models"] == ["qwen:latest"]


def test_the_agentic_capabilities_cover_every_provider(world: World):
    providers = (
        world.client().get("/providers/agentic-capabilities").json()["providers"]
    )
    assert {"hasAdapter", "degradesTo", "contextUsage"} <= providers["claude"].keys()


# ---------------------------------------------------------------------------
# Health
# ---------------------------------------------------------------------------


def test_db_health_up_and_down(world: World, monkeypatch, tmp_path):
    db = importlib.import_module("validated_keys_db")
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "keys.sqlite3"))
    client = world.client()
    assert client.get("/db/health").json() == {"db_up": True}

    def broken():
        raise OSError("disk")

    monkeypatch.setattr(db, "get_db", broken)
    answer = client.get("/db/health").json()
    assert answer["db_up"] is False


def test_health_is_degraded_when_the_database_fails(world: World, monkeypatch):
    db = importlib.import_module("validated_keys_db")

    def broken():
        raise OSError("disk")

    def flaky(name):
        if name == "ollama":
            raise RuntimeError("probe")
        return None

    monkeypatch.setattr(db, "get_db", broken)
    monkeypatch.setattr(world.module, "get_env_provider_config", flaky)

    answer = world.client().get("/health").json()

    assert answer["status"] == "degraded"
    assert answer["subsystems"]["database"]["status"] == "error"
    assert answer["subsystems"]["providers"]["available"]["ollama"] is False


def test_health_says_only_the_verdict_in_server_mode(
    world: World, monkeypatch, tmp_path
):
    db = importlib.import_module("validated_keys_db")
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "keys.sqlite3"))
    monkeypatch.setattr(world.module, "_server_mode_active", lambda: True)
    monkeypatch.setattr(world.module, "get_env_provider_config", lambda _n: None)

    assert world.client().get("/health").json() == {"status": "healthy"}


# ---------------------------------------------------------------------------
# Start and stop
# ---------------------------------------------------------------------------


async def test_the_api_starts_and_stops_even_when_its_helpers_fail(
    world: World, monkeypatch, caplog
):
    analytics = importlib.import_module("analytics")
    scheduler = importlib.import_module("services.hooks.scheduler")

    def fail():
        raise RuntimeError("no db")

    async def fail_async():
        raise RuntimeError("no loop")

    monkeypatch.setattr(analytics, "init_database", fail)
    monkeypatch.setattr(scheduler, "start_hook_scheduler", fail)
    monkeypatch.setattr(scheduler, "stop_hook_scheduler", fail_async)

    async with world.module.lifespan(world.module.app):
        pass

    assert "Could not initialize analytics database" in caplog.text
    assert "Could not start hook scheduler" in caplog.text


# ---------------------------------------------------------------------------
# SSRF validator corners the route tests do not reach
# ---------------------------------------------------------------------------


def test_an_authorized_provider_with_a_port_refuses_another_port(
    world: World, monkeypatch
):
    monkeypatch.setitem(
        world.module.AUTHORIZED_URLS, "custom", "https://llm.example:8443"
    )
    with pytest.raises(ValueError, match="Port 9443 is not authorized"):
        world.module.validate_url_ssrf("custom", "https://llm.example:9443/v1")


def test_an_unparsable_url_is_refused(world: World):
    with pytest.raises(ValueError, match="Invalid URL format"):
        world.module.validate_url_ssrf("ollama", "http://[::1")


def _resolve_to(monkeypatch, *infos):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: list(infos))


def test_a_name_resolving_to_nothing_is_refused(world: World, monkeypatch):
    _resolve_to(monkeypatch)
    with pytest.raises(ValueError, match="No addresses resolved"):
        world.module.validate_url_ssrf("custom", "https://llm.example")


def test_an_unreadable_resolved_address_is_refused(world: World, monkeypatch):
    _resolve_to(monkeypatch, (socket.AF_INET, 1, 6, "", ("not-an-ip", 0)))
    with pytest.raises(ValueError, match="could not be read"):
        world.module.validate_url_ssrf("custom", "https://llm.example")


def test_a_public_ipv6_answer_is_pinned_in_brackets(world: World, monkeypatch):
    _resolve_to(
        monkeypatch, (socket.AF_INET6, 1, 6, "", ("2606:4700:4700::1111", 0, 0, 0))
    )
    assert (
        world.module.validate_url_ssrf("custom", "https://llm.example:8443/v1")
        == "https://[2606:4700:4700::1111]:8443"
    )


def test_a_range_listed_only_by_the_validator_is_refused(world: World, monkeypatch):
    import ipaddress

    _resolve_to(monkeypatch, (socket.AF_INET, 1, 6, "", ("8.8.8.8", 0)))
    monkeypatch.setattr(
        world.module, "PRIVATE_IP_RANGES", [ipaddress.IPv4Network("8.8.8.0/24")]
    )
    with pytest.raises(ValueError, match="in private range"):
        world.module.validate_url_ssrf("custom", "https://llm.example")
