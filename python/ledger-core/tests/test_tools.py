"""The commands of the CLI, on the memory store."""

from __future__ import annotations

import io
import json
import re
from pathlib import Path
from typing import Any

import pytest

from ledger_core import ConfigurationError, MemoryStore
from ledger_core.conformance import account
from ledger_core.tools import Tools


@pytest.fixture
def tools() -> Tools:
    runtime = account.runtime(MemoryStore())
    for command_id, command_type, data in [
        ("c1", "account.open", {"accountId": "a1", "customerId": "x"}),
        ("c2", "account.deposit", {"accountId": "a1", "depositId": "d1", "amount": 10}),
    ]:
        assert runtime.send_command(command_type, data=data, id=command_id).status == "accepted"
    return Tools(runtime, out=io.StringIO())


def output(tools: Tools) -> str:
    assert isinstance(tools.out, io.StringIO)
    return tools.out.getvalue()


def test_streams_prints_a_table(tools: Tools) -> None:
    assert tools.streams("account") == 0
    header, row = output(tools).splitlines()
    assert re.fullmatch(r"stream\s+version\s+last type\s+last time", header)
    assert re.match(r"account-a1\s+3\s+ledger.handled\s+\d{4}-", row)


def test_read_prints_json_lines(tools: Tools) -> None:
    tools.read("account-a1", position=2, limit=1)
    message = json.loads(output(tools))
    assert (message["type"], message["position"]) == ("Deposited", "2")


def test_replay_prints_the_entity_after_each_message(tools: Tools) -> None:
    tools.replay("account-a1")
    rows = [json.loads(line) for line in output(tools).splitlines()]
    assert [row["entity"]["balance"] for row in rows] == [0, 0, 10, 10]


def test_drop_snapshots_drops_them_and_counts_the_entities_that_had_one(tools: Tools) -> None:
    # The account keeps a snapshot after each 10 messages.
    for number in range(2, 11):
        data = {"accountId": "a1", "depositId": f"d{number}", "amount": 10}
        assert tools.runtime.send_command("account.deposit", data=data, id=f"s{number}").status == "accepted"

    def last() -> str | None:
        message = tools.runtime.message_store.last_message("account:snapshot-a1")
        return message.type if message else None

    assert last() == "ledger.snapshot"
    tools.drop_snapshots("account")
    assert last() == "ledger.snapshot_dropped"
    tools.drop_snapshots("account")
    assert output(tools).splitlines() == [
        "ledger: dropped the snapshots of 1 entity",
        "ledger: dropped the snapshots of 0 entities",
    ]


def test_rebuild_and_rewind_name_a_view(tools: Tools) -> None:
    tools.rebuild("account_activity")
    tools.rewind("account_activity")
    assert output(tools).splitlines() == [
        "ledger: 1 event applied to account_activity",
        "ledger: the consumers named account_activity start again from the first message",
    ]
    with pytest.raises(ConfigurationError):
        tools.rewind("nothing")


def test_contract_writes_the_file(tools: Tools, tmp_path: Path) -> None:
    path = tmp_path / "contract.json"
    tools.contract(path, "test")
    assert output(tools) == f"ledger: wrote {path}\n"
    written = json.loads(path.read_text())
    assert written["server"] == "test"
    assert "commands" in written


def test_conformance_runs_the_store_suite(tools: Tools) -> None:
    assert tools.conformance() == 0
    assert re.search(r"^ledger: \d+ passed, 0 failed, \d+ skipped$", output(tools), re.M)


def test_conformance_gives_1_when_a_case_fails() -> None:
    class BrokenStore(MemoryStore):
        def stream_version(self, stream_name: str) -> Any:
            return 99

    tools = Tools(account.runtime(BrokenStore()), out=io.StringIO())
    assert tools.conformance() == 1
    assert re.search(r"^FAIL ", output(tools), re.M)
