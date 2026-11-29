"""The analytics session: rolled back on an error, always closed; any database URL."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import analytics.database as database
import pytest
import sqlalchemy

MODULE = Path(database.__file__)


class _Session:
    def __init__(self) -> None:
        self.calls: list[str] = []

    def rollback(self) -> None:
        self.calls.append("rollback")

    def close(self) -> None:
        self.calls.append("close")


def test_a_session_is_closed_after_use(monkeypatch):
    session = _Session()
    monkeypatch.setattr(database, "SessionLocal", lambda: session)
    gen = database.get_db()
    assert next(gen) is session
    with pytest.raises(StopIteration):
        next(gen)
    assert session.calls == ["close"]


def test_an_error_rolls_the_session_back_then_closes_it(monkeypatch):
    session = _Session()
    monkeypatch.setattr(database, "SessionLocal", lambda: session)
    gen = database.get_db()
    next(gen)
    with pytest.raises(RuntimeError):
        gen.throw(RuntimeError("query failed"))
    assert session.calls == ["rollback", "close"]


def test_a_server_database_url_gets_a_plain_engine(monkeypatch):
    made: list[tuple[str, dict]] = []
    real_engine = sqlalchemy.create_engine

    def fake_engine(url, **kwargs):
        made.append((url, kwargs))
        return real_engine("sqlite://")

    monkeypatch.setenv("ANALYTICS_DATABASE_URL", "postgresql://db.example.test/a")
    monkeypatch.setattr(sqlalchemy, "create_engine", fake_engine)
    spec = importlib.util.spec_from_file_location("analytics._database_probe", MODULE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert made == [("postgresql://db.example.test/a", {"echo": False})]
    assert module.DATABASE_URL.startswith("postgresql")
