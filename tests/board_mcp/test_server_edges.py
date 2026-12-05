"""``workpilot-board`` edges: odd plans, split groups, unreadable files, and the stdio loop."""

from __future__ import annotations

import asyncio
import io
import json
from pathlib import Path

import pytest
from board_mcp import server
from board_mcp.server import (
    call_tool,
    create_card,
    edit_card,
    list_resources,
    read_resource,
    resolve_root,
    serve,
)


def _card(root: Path, card_id: str, **plan) -> Path:
    directory = root / ".workpilot" / "specs" / card_id
    directory.mkdir(parents=True)
    plan = {"feature": card_id, "status": "pending", "phases": [], **plan}
    (directory / "implementation_plan.json").write_text(
        json.dumps(plan), encoding="utf-8"
    )
    return directory


def _call(root: Path, name: str, **arguments) -> tuple[str, bool]:
    result = asyncio.run(call_tool(root, name, arguments))
    return result["content"][0]["text"], result["isError"]


class TestCards:
    def test_the_root_comes_from_the_argument_then_the_environment(
        self, tmp_path, monkeypatch
    ):
        monkeypatch.setenv(server.ROOT_ENV, str(tmp_path / "env"))
        assert resolve_root() == (tmp_path / "env").resolve()
        assert resolve_root(str(tmp_path)) == tmp_path.resolve()

    def test_odd_phases_and_subtasks_are_not_counted(self, tmp_path):
        directory = _card(
            tmp_path,
            "001-a",
            phases=["x", {"subtasks": ["y", {"status": "completed"}, {}]}],
        )
        assert server._subtasks(
            json.loads(
                (directory / "implementation_plan.json").read_text(encoding="utf-8")
            )
        ) == (
            1,
            2,
        )

    @pytest.mark.parametrize(
        ("group", "expected"),
        [
            (
                {"parent": "001-big", "index": 2, "total": 3},
                {"id": "001-big", "title": "001-big", "index": 2, "total": 3},
            ),
            ({"parent": "001-big", "index": 4, "total": 3}, None),
            ({"parent": "../x", "index": 1, "total": 2}, None),
            ("001-big", None),
        ],
    )
    def test_a_part_of_a_split_task_names_its_group(self, tmp_path, group, expected):
        directory = _card(tmp_path, "002-part")
        (directory / "task_metadata.json").write_text(
            json.dumps({"splitGroup": group}), encoding="utf-8"
        )
        assert server.summary(directory).get("group") == expected

    def test_a_card_from_the_team_server_records_who_made_it(self, tmp_path):
        card = create_card(tmp_path, "From the server", None, created_by="user-7")
        meta = json.loads(
            (
                tmp_path / ".workpilot" / "specs" / card["id"] / "task_metadata.json"
            ).read_text(encoding="utf-8")
        )
        assert meta["createdBy"] == "user-7"

    def test_a_title_alone_leaves_the_description(self, tmp_path):
        directory = _card(tmp_path, "003-edit", description="kept")
        card = edit_card(tmp_path, directory, "New name", None)
        plan = json.loads(
            (directory / "implementation_plan.json").read_text(encoding="utf-8")
        )
        assert card["title"] == "New name" and plan["description"] == "kept"

    def test_a_card_removed_while_waited_on_is_an_error(self, tmp_path):
        with pytest.raises(ValueError, match="no card"):
            asyncio.run(server.wait_for_card(tmp_path, "004-gone", ("done",), 1))


class TestFiles:
    def test_a_spec_that_cannot_be_read_is_left_out(self, tmp_path, monkeypatch):
        (tmp_path / "spec.md").write_text("# spec\n", encoding="utf-8")
        real = Path.read_text

        def read_text(self, *args, **kwargs):
            if self.name == "spec.md":
                raise PermissionError("locked")
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "read_text", read_text)
        assert server._own_file(tmp_path, Path("spec.md"), 1000) is None

    def test_a_file_that_resolves_out_of_its_folder_is_not_served(
        self, tmp_path, monkeypatch
    ):
        (tmp_path / "spec.md").write_text("# spec\n", encoding="utf-8")
        real = Path.resolve

        def resolve(self, *args, **kwargs):
            if self.name == "spec.md":
                return tmp_path.parent / "elsewhere" / "spec.md"
            return real(self, *args, **kwargs)

        monkeypatch.setattr(Path, "resolve", resolve)
        assert server._own_file(tmp_path, Path("spec.md"), 1000) is None

    def test_the_roadmap_is_listed_first_and_an_unknown_uri_is_none(self, tmp_path):
        roadmap = tmp_path / server.ROADMAP_FILE
        roadmap.parent.mkdir(parents=True)
        _card(tmp_path, "005-a")
        assert [r["name"] for r in list_resources(tmp_path)] == ["005-a"]
        roadmap.write_text(json.dumps({"phases": [], "features": []}), encoding="utf-8")
        resources = list_resources(tmp_path)
        assert [r["name"] for r in resources] == ["roadmap", "005-a"]
        assert read_resource(tmp_path, "workpilot://ideas") is None


class TestTools:
    def test_unknown_cards_and_tools(self, tmp_path):
        for tool in ("get_spec", "update_card"):
            assert _call(tmp_path, tool, card_id="006-none", title="x") == (
                "Error: no such card on this board",
                True,
            )
        assert _call(tmp_path, "start_build") == (
            "Error: unknown tool 'start_build'",
            True,
        )

    def test_a_board_that_cannot_be_read_is_one_plain_error(
        self, tmp_path, monkeypatch
    ):
        def broken(root, column=None):
            raise PermissionError("denied")

        monkeypatch.setattr(server, "list_cards", broken)
        assert _call(tmp_path, "list_cards") == (
            "Error: the board could not be read or written",
            True,
        )


class TestStdio:
    def test_streams_are_reconfigured_to_utf8_when_they_can_be(self):
        stream = io.TextIOWrapper(io.BytesIO(), encoding="latin-1")
        assert server._utf8(stream) is stream and stream.encoding == "utf-8"
        plain = io.StringIO()
        assert server._utf8(plain) is plain

    def test_blank_lines_are_skipped_and_a_failing_call_answers_an_error(
        self, tmp_path, monkeypatch
    ):
        async def broken(root, message):
            raise RuntimeError("handler broke")

        monkeypatch.setattr(server, "handle", broken)
        stdin = io.StringIO(
            "\n   \n" + json.dumps({"jsonrpc": "2.0", "id": 9, "method": "ping"}) + "\n"
        )
        stdout = io.StringIO()
        serve(tmp_path, stdin, stdout)
        (reply,) = [json.loads(line) for line in stdout.getvalue().splitlines()]
        assert reply == {
            "jsonrpc": "2.0",
            "id": 9,
            "error": {"code": -32603, "message": "handler broke"},
        }
