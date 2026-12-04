"""Context management when a file, a module or a provider fails: each step keeps going."""

from __future__ import annotations

import json
import sys
import types
from pathlib import Path

import context_mgmt
import pytest
from context_mgmt import (
    actions,
    capabilities,
    marker,
    policy,
    recovery,
    sdk_usage,
    windows,
)


def _fails(*args, **kwargs):
    raise RuntimeError("down")


def _module(monkeypatch, name: str, **attrs) -> None:
    module = types.ModuleType(name)
    for key, value in attrs.items():
        setattr(module, key, value)
    monkeypatch.setitem(sys.modules, name, module)


@pytest.fixture
def spec(tmp_path: Path) -> Path:
    policy._cache.clear()
    folder = tmp_path / "spec"
    folder.mkdir()
    return folder


def test_a_policy_that_cannot_load_keeps_the_native_defaults(monkeypatch, spec):
    monkeypatch.setattr(context_mgmt, "load_context_policy", _fails)
    assert context_mgmt.native_auto_compact_env(spec) == {}
    assert context_mgmt.codex_auto_compact_limit(spec, 200_000) is None


class TestActions:
    def test_a_resume_marker_that_cannot_be_archived_is_left(self, spec, monkeypatch):
        marker_file = spec / ".session.json"
        marker_file.write_text("{}", encoding="utf-8")
        monkeypatch.setattr(Path, "rename", _fails_os)
        actions._forget_resume_pointer(spec, "cleared")
        assert marker_file.exists()

    def test_logs_that_cannot_be_archived_still_clear_the_thread(
        self, spec, monkeypatch
    ):
        _module(
            monkeypatch,
            "core.conversation_log",
            archive_all_logs=_fails,
            replace_with_summary=_fails,
        )
        assert actions.apply_clear(spec, "Phase: coding") == 0
        assert (spec / "context" / "handoff_pending.md").read_text(
            encoding="utf-8"
        ) == "Phase: coding"
        assert (
            actions.apply_compact(
                spec, provider="ollama", model="m", phase="coding", summary="s"
            )
            is False
        )


def _fails_os(*args, **kwargs):
    raise PermissionError("locked")


def test_a_provider_whose_capabilities_cannot_be_read_is_emulated(monkeypatch):
    _module(monkeypatch, "skills_registry.providers", get_provider_capabilities=_fails)
    caps = capabilities.context_capabilities("ollama")
    assert (caps.compact, caps.usage) == ("emulated", "estimated")


class TestMarker:
    def test_a_request_that_cannot_be_written_is_not_made(self, tmp_path):
        assert marker.write_context_action(tmp_path / "gone", "clear") is False

    @pytest.mark.parametrize("content", ["{broken", json.dumps({"action": "explode"})])
    def test_a_broken_or_unknown_request_is_none(self, spec, content):
        marker._path(spec).write_text(content, encoding="utf-8")
        assert marker.read_context_action(spec) is None

    def test_a_request_for_another_subtask_is_left_for_it(self, spec):
        marker.write_context_action(spec, "clear", phase="coding", subtask_id="1.2")
        assert marker.consume_context_action(spec, "coding", "1.1") is None
        assert marker.consume_context_action(spec, "qa_review", "1.2") is None
        assert marker._path(spec).exists()

    def test_a_request_that_cannot_be_deleted_is_still_served(self, spec, monkeypatch):
        marker.write_context_action(spec, "compact")
        monkeypatch.setattr(Path, "unlink", _fails_os)
        assert marker.consume_context_action(spec, "coding", None).action == "compact"


class TestPolicy:
    def test_a_threshold_that_is_not_a_number_is_the_default(self):
        assert (
            policy.policy_from_dict({"thresholdPct": "high"}).threshold_pct
            == policy.DEFAULT_THRESHOLD_PCT
        )

    def test_a_task_without_metadata_has_the_default_policy(self, spec):
        assert policy.load_context_policy(spec) == policy.DEFAULT_POLICY

    def test_a_policy_file_that_breaks_keeps_the_last_good_one(self, spec):
        meta = spec / "task_metadata.json"
        meta.write_text("{broken", encoding="utf-8")
        assert policy.load_context_policy(spec) == policy.DEFAULT_POLICY
        meta.write_text(
            json.dumps({"contextPolicy": {"mode": "clear", "thresholdPct": 70}}),
            encoding="utf-8",
        )
        good = policy.load_context_policy(spec)
        meta.write_text("{broken again, and longer", encoding="utf-8")
        assert policy.load_context_policy(spec) == good and good.mode == "clear"


class TestRecovery:
    def _enabled(self, spec):
        (spec / "task_metadata.json").write_text(
            json.dumps({"contextPolicy": {"mode": "auto"}}), encoding="utf-8"
        )

    def test_a_clear_that_fails_lets_the_caller_halt(self, spec, monkeypatch):
        self._enabled(spec)
        _module(monkeypatch, "core.conversation_log", read_log=_fails)
        assert (
            recovery.recover_from_prompt_too_long(
                spec, spec, "coding", "1.1", provider="p", model="m"
            )
            is False
        )

    def test_a_count_or_an_event_that_cannot_be_kept_still_retries(
        self, spec, monkeypatch
    ):
        self._enabled(spec)
        _module(
            monkeypatch,
            "core.conversation_log",
            read_log=lambda *a: [],
            archive_all_logs=lambda *a: 0,
        )
        _module(
            monkeypatch,
            "core.task_event",
            TaskEventEmitter=types.SimpleNamespace(from_spec_dir=_fails),
        )
        real_write = Path.write_text

        def write_text(self, *args, **kwargs):
            if self.name == "state.json":
                raise PermissionError("locked")
            return real_write(self, *args, **kwargs)

        monkeypatch.setattr(Path, "write_text", write_text)
        assert (
            recovery.recover_from_prompt_too_long(
                spec, spec, "coding", "1.1", provider="p", model="m"
            )
            is True
        )


class TestUsageProbe:
    def test_usage_that_is_not_a_mapping_fills_nothing(self):
        assert sdk_usage.claude_context_fill("1000") == 0

    def test_a_native_compaction_starts_cold_and_other_messages_are_ignored(self):
        probe = sdk_usage.SdkUsageProbe(model="m")
        calls = []
        probe.usage_ledger = types.SimpleNamespace(
            boundary=lambda: calls.append("boundary")
        )
        probe.update(types.SimpleNamespace(subtype="compact_boundary"))
        probe.update(types.SimpleNamespace(subtype="init"))
        assert calls == ["boundary"] and probe.last_usage is None


class TestWindows:
    def test_the_registry_answers_before_the_table(self, monkeypatch):
        _module(
            monkeypatch,
            "public_model_registry",
            cached_context_window=lambda model: 123_000,
        )
        assert windows.resolve_context_window("unknown-model") == 123_000

    def test_a_registry_that_fails_leaves_the_table(self, monkeypatch):
        _module(monkeypatch, "public_model_registry", cached_context_window=_fails)
        assert windows.resolve_context_window(
            "unknown-model"
        ) == windows.window_from_table("unknown-model")

    def test_a_catalog_that_fails_leaves_the_announced_window(self, monkeypatch):
        _module(monkeypatch, "cost_intelligence.catalog", long_context_threshold=_fails)
        assert windows.effective_window("grok-4", 256_000) == 256_000
