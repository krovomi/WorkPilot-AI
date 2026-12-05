"""The browser controller against a stand-in Playwright, the baselines, and the models' payloads."""

from __future__ import annotations

import asyncio
import json
import sys
import types
from pathlib import Path

import pytest
from browser_agent import _naming
from browser_agent.browser_controller import BrowserController
from browser_agent.models import (
    BaselineInfo,
    BrowserAgentStats,
    ComparisonResult,
    TestInfo,
    TestResult,
    TestRunResult,
)
from browser_agent.visual_regression import VisualRegressionEngine
from PIL import Image


class _Page:
    def __init__(self, fail_screenshot: bool = False):
        self.url = "about:blank"
        self.viewport_size = None
        self.handlers: dict = {}
        self.closed = False

    def on(self, event, handler):
        self.handlers[event] = handler

    async def goto(self, url, wait_until, timeout):
        self.url = url
        return types.SimpleNamespace(status=200) if url.startswith("http") else None

    async def title(self):
        return "Home"

    async def screenshot(self, path, full_page):
        Image.new("RGB", (4, 3), "white").save(path)

    async def close(self):
        self.closed = True


class _Browser:
    def __init__(self, page_error: Exception | None = None):
        self.page = _Page()
        self.page_error = page_error
        self.closed = False

    async def new_page(self):
        if self.page_error:
            raise self.page_error
        return self.page

    async def close(self):
        self.closed = True


def _playwright(monkeypatch, browser: _Browser) -> types.SimpleNamespace:
    driver = types.SimpleNamespace(stopped=False)

    async def launch(headless):
        driver.headless = headless
        return browser

    async def stop():
        driver.stopped = True

    driver.chromium = types.SimpleNamespace(launch=launch)
    driver.stop = stop

    class _Starter:
        async def start(self):
            return driver

    package = types.ModuleType("playwright")
    api = types.ModuleType("playwright.async_api")
    api.async_playwright = _Starter
    monkeypatch.setitem(sys.modules, "playwright", package)
    monkeypatch.setitem(sys.modules, "playwright.async_api", api)
    return driver


class TestController:
    def test_every_call_needs_a_launched_page(self, tmp_path):
        controller = BrowserController(tmp_path)
        with pytest.raises(RuntimeError, match="not launched"):
            _ = controller.page
        for call in (controller.navigate("http://x"), controller.screenshot("home")):
            with pytest.raises(RuntimeError, match="not launched"):
                asyncio.run(call)

    def test_without_playwright_the_launch_says_how_to_install_it(
        self, tmp_path, monkeypatch
    ):
        monkeypatch.setitem(sys.modules, "playwright.async_api", None)
        with pytest.raises(RuntimeError, match="pip install playwright"):
            asyncio.run(BrowserController(tmp_path).launch())

    def test_a_launch_that_fails_half_way_closes_what_started(
        self, tmp_path, monkeypatch
    ):
        browser = _Browser(page_error=OSError("no display"))
        driver = _playwright(monkeypatch, browser)
        controller = BrowserController(tmp_path, headless=False)
        with pytest.raises(OSError, match="no display"):
            asyncio.run(controller.launch())
        assert browser.closed and driver.stopped and driver.headless is False
        assert controller._browser is None and controller._playwright is None

    def test_a_screenshot_of_a_page_then_a_clean_close(self, tmp_path, monkeypatch):
        browser = _Browser()
        driver = _playwright(monkeypatch, browser)
        controller = BrowserController(tmp_path)

        async def session():
            await controller.launch()
            console = browser.page.handlers["console"]
            console(types.SimpleNamespace(type="error", text="boom"))
            console(types.SimpleNamespace(type="log", text="hello"))
            assert list(controller._console_errors) == ["[error] boom"]
            assert controller.page is browser.page
            assert (await controller.navigate("file:///x"))["status"] is None
            info = await controller.screenshot("../home page", url="http://app.test/")
            again = await controller.screenshot("same page")
            assert again.url == "http://app.test/"
            await controller.close()
            await controller.close()  # nothing left to close
            return info

        info = asyncio.run(session())
        assert info.url == "http://app.test/" and (info.width, info.height) == (
            1280,
            720,
        )
        assert Path(info.path).parent == controller.screenshots_dir.resolve()
        assert browser.page.closed and browser.closed and driver.stopped

    def test_screenshots_are_listed_by_name_newest_first(self, tmp_path):
        controller = BrowserController(tmp_path)
        Image.new("RGB", (8, 6)).save(
            controller.screenshots_dir / "home_20261129_101010.png"
        )
        (controller.screenshots_dir / "broken.png").write_bytes(b"not a png")
        listed = {s.name: (s.width, s.height) for s in controller.list_screenshots()}
        assert listed == {"home": (8, 6), "broken": (0, 0)}
        for item in controller.screenshots_dir.iterdir():
            item.unlink()
        controller.screenshots_dir.rmdir()
        assert controller.list_screenshots() == []

    def test_an_artifact_path_through_a_link_out_of_its_folder_is_refused(
        self, tmp_path
    ):
        root = tmp_path / "shots"
        root.mkdir()
        try:
            (root / "home.png").symlink_to(tmp_path / "elsewhere.png")
        except (OSError, NotImplementedError):
            return  # no links on this system: nothing can lead out of the folder
        with pytest.raises(ValueError, match="escapes"):
            _naming.safe_artifact_path(root, "home", ".png", fallback="shot")


class TestBaselines:
    def test_missing_files_are_named(self, tmp_path):
        engine = VisualRegressionEngine(tmp_path)
        with pytest.raises(FileNotFoundError, match="Screenshot not found"):
            engine.set_baseline("home", tmp_path / "none.png")
        with pytest.raises(FileNotFoundError, match="No baseline found"):
            engine.compare("home", tmp_path / "none.png")
        shot = tmp_path / "shot.png"
        Image.new("RGB", (4, 4)).save(shot)
        engine.set_baseline("home", shot)
        with pytest.raises(FileNotFoundError, match="Current screenshot not found"):
            engine.compare("home", tmp_path / "none.png")

    def test_a_baseline_that_is_not_an_image_has_no_size(self, tmp_path):
        source = tmp_path / "odd.png"
        source.write_bytes(b"not a png")
        info = VisualRegressionEngine(tmp_path).set_baseline("odd", source)
        assert (info.width, info.height) == (0, 0)

    def test_without_pillow_a_comparison_says_how_to_install_it(
        self, tmp_path, monkeypatch
    ):
        engine = VisualRegressionEngine(tmp_path)
        shot = tmp_path / "shot.png"
        Image.new("RGB", (4, 4)).save(shot)
        engine.set_baseline("home", shot)
        monkeypatch.setitem(sys.modules, "PIL", None)
        with pytest.raises(RuntimeError, match="pip install Pillow"):
            engine.compare("home", shot)

    def test_a_resized_page_with_one_changed_corner(self, tmp_path):
        engine = VisualRegressionEngine(tmp_path, threshold=99.0)
        base = Image.new("RGB", (10, 10), "white")
        base.save(tmp_path / "base.png")
        engine.set_baseline("home", tmp_path / "base.png")
        current = Image.new("RGB", (20, 20), "white")
        for x in range(10):
            for y in range(10):
                current.putpixel((x, y), (0, 0, 0))
        current.save(tmp_path / "current.png")
        result = engine.compare("home", tmp_path / "current.png")
        assert 0 < result.diff_pixels < 100 and not result.passed
        assert Path(result.diff_image_path).is_file()

    def test_baselines_are_listed_and_deleted(self, tmp_path):
        engine = VisualRegressionEngine(tmp_path)
        shot = tmp_path / "shot.png"
        Image.new("RGB", (3, 2)).save(shot)
        engine.set_baseline("home", shot)
        (engine.baselines_dir / "broken.json").write_text("{not json", encoding="utf-8")
        (engine.baselines_dir / "orphan.json").write_text(
            json.dumps({"name": "orphan"}), encoding="utf-8"
        )
        assert [(b.name, b.width, b.height) for b in engine.list_baselines()] == [
            ("home", 3, 2)
        ]
        assert engine.delete_baseline("home") is True
        assert engine.delete_baseline("home") is False
        for item in engine.baselines_dir.iterdir():
            item.unlink()
        engine.baselines_dir.rmdir()
        assert engine.list_baselines() == []


def test_the_models_speak_camel_case_to_the_dashboard():
    assert BaselineInfo("a", "p", "t", 1, 2).to_dict()["createdAt"] == "t"
    assert TestInfo(name="a", path="p", type="go").to_dict()["type"] == "go"
    assert (
        TestResult(name="a", path="p", status="passed", duration_ms=1.0).to_dict()[
            "durationMs"
        ]
        == 1.0
    )
    assert (
        TestRunResult(
            total=1, passed=1, failed=0, skipped=0, duration_ms=2.0
        ).to_dict()["durationMs"]
        == 2.0
    )
    assert "totalTests" in BrowserAgentStats().to_dict()
    result = ComparisonResult("a", "b", "c", None, 99.0, 1, True, 95.0)
    assert result.to_dict()["matchPercentage"] == 99.0
