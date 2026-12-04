"""The Playwright engine when the browser fails mid-session.

`test_verify_devtools.py` drives a real Chromium; the failures here are the
ones a real browser gives only by accident (a trace that cannot be written,
a page that will not reopen after its video, a click on an element that
went away, a screenshot of a crashed page, a page that reports no metric).
Stand-ins of Playwright's page, context and browser raise them on cue; the
session must answer each with a reason, never an exception.
"""

from __future__ import annotations

import asyncio

from playwright.async_api import Error as PlaywrightError
from verify import devtools as devtools_module
from verify.devtools import BrowserSession, _num


class Tracing:
    async def start(self, **_kwargs):
        raise PlaywrightError("tracing is already started")

    async def stop(self, path=None):
        raise PlaywrightError("the context was closed")


class Context:
    tracing = Tracing()

    async def new_page(self):
        raise PlaywrightError("the context was closed")


class Gone:
    """An element that went away between the snapshot and the action."""

    first = None

    async def count(self):
        return 1

    async def click(self, timeout):
        raise PlaywrightError("element is not attached to the DOM")

    async def fill(self, value, timeout):
        raise PlaywrightError("element is not editable")


class Page:
    def __init__(self):
        Gone.first = Gone()

    def on(self, *_args):
        pass

    def locator(self, _selector):
        return Gone()

    async def screenshot(self, **_kwargs):
        raise PlaywrightError("Target crashed")

    async def add_init_script(self, _script):
        pass

    async def goto(self, *_args, **_kwargs):
        return None

    async def wait_for_timeout(self, _ms):
        pass

    async def evaluate(self, _script):
        return {"lcp": "n/a", "cls": None}


class Browser:
    async def start_tracing(self, **_kwargs):
        pass

    async def stop_tracing(self):
        raise PlaywrightError("tracing was not started")

    async def close(self):
        raise RuntimeError("the browser is already gone")


class Driver:
    def __init__(self):
        self.stopped = False

    async def stop(self):
        self.stopped = True


def _session(tmp_path) -> BrowserSession:
    session = BrowserSession(
        tmp_path, prefer="playwright", trace_path=tmp_path / "t.zip"
    )
    session.engine = "playwright"
    session._pw = Driver()
    session._browser = Browser()
    session._context = Context()
    session._page = Page()
    return session


def test_a_trace_that_cannot_be_written_is_a_reason(tmp_path) -> None:
    session = _session(tmp_path)
    session._tracing = True
    assert asyncio.run(session.save_trace()) is None
    assert session.reasons == [
        "playwright: the trace could not be written (the context was closed)"
    ]


def test_a_page_that_will_not_reopen_after_its_video(tmp_path, monkeypatch) -> None:
    from verify import walkthrough

    async def no_ffmpeg(page, base, *, keep):
        return None, "no video: ffmpeg is missing"

    monkeypatch.setattr(walkthrough, "finish_video", no_ffmpeg)
    session = _session(tmp_path)
    session._filming = True
    assert asyncio.run(session.save_video()) is None
    assert session.video_note == "no video: ffmpeg is missing"
    assert session.reasons == [
        "playwright: no video: ffmpeg is missing",
        "playwright: no page after the video (the context was closed)",
    ]
    assert session._page is None


def test_actions_on_an_element_that_went_away_are_answers(tmp_path) -> None:
    session = _session(tmp_path)
    session._uids_ready = True

    async def scenario():
        return (
            await session.click("e1"),
            await session.fill("e2", "a@b.c"),
            await session.screenshot(tmp_path / "shots" / "x.png"),
        )

    clicked, filled, shot = asyncio.run(scenario())
    assert clicked == "MCP tool error: element is not attached to the DOM"
    assert filled == "MCP tool error: element is not editable"
    assert shot is False


def test_a_page_that_reports_no_metric_says_so(tmp_path) -> None:
    session = _session(tmp_path)
    result = asyncio.run(session.perf_trace("http://127.0.0.1:1/", tmp_path / "p.json"))
    assert result.reason == "the page reported no metric"
    # The trace could not be stopped: no trace is claimed.
    assert result.trace_path in ("", None)
    assert _num("n/a") is None and _num(None) is None and _num("12") == 12.0


def test_closing_a_session_whose_browser_is_gone_still_stops_playwright(
    tmp_path,
) -> None:
    session = _session(tmp_path)
    driver = session._pw
    asyncio.run(session.close())
    assert driver.stopped and session._pw is None


def test_a_trace_that_cannot_start_leaves_the_session_open(
    tmp_path, monkeypatch
) -> None:
    session = BrowserSession(
        tmp_path, prefer="playwright", trace_path=tmp_path / "t.zip"
    )

    class Chromium:
        async def launch(self, **_kwargs):
            return LaunchedBrowser()

    class LaunchedBrowser:
        async def new_context(self, **_kwargs):
            return Context()

    class Playwright:
        chromium = Chromium()

        async def stop(self):
            pass

    class Starter:
        async def start(self):
            return Playwright()

    async def new_page():
        return Page()

    monkeypatch.setattr(Context, "new_page", lambda self: new_page())
    monkeypatch.setattr(
        "playwright.async_api.async_playwright", lambda: Starter(), raising=True
    )
    monkeypatch.setattr(devtools_module, "chrome_executable", lambda *_a: "")
    started = asyncio.run(session._start_playwright())
    assert started is True
    assert session.reasons == ["playwright: no trace (tracing is already started)"]
    assert session._tracing is False
