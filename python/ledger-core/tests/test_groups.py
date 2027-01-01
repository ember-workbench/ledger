"""The positions of a consumer group: the parts that conformance/runtime/groups.yaml cannot check."""

from __future__ import annotations

import io
import logging
from collections.abc import Sequence
from typing import Any

import pytest

from ledger_core import ConfigurationError, Consumer, Host, MemoryStore, MessageData, Runtime
from ledger_core import stream_name as streams
from ledger_core.conformance import account
from ledger_core.message_store import MessageStore
from ledger_core.tools import Tools

SHARED = "account:command+position-host"


def consumer(store: MessageStore, member: int | None = None, size: int | None = None) -> Consumer:
    return Consumer(store, "account:command", name="host", group_member=member, group_size=size)


def data_of(store: MessageStore, stream: str) -> list[dict[str, Any]]:
    return [message.data for message in store.read_stream(stream)]


def write(store: MessageStore, position: int) -> None:
    store.write([MessageData(type="ledger.position", data={"position": position})], SHARED)


def test_the_names_of_the_streams() -> None:
    store = MemoryStore()
    assert streams.position_stream("account", "balances") == "account:position-balances"
    assert streams.position_stream("account:command", "host") == SHARED
    assert streams.position_stream("account:command", "host", member=1, size=2) == f"{SHARED}+1of2"
    assert consumer(store).position_stream == SHARED
    assert consumer(store, 0, 1).position_stream == SHARED
    assert consumer(store, 1, 2).position_stream == f"{SHARED}+1of2"


def test_a_consumer_with_no_group_writes_the_same_position_as_ledger_0_1(caplog: pytest.LogCaptureFixture) -> None:
    store = MemoryStore()
    store.write([MessageData(type="account.open")], "account:command-a1")
    assert consumer(store).position() == 1
    consumer(store).run_once(lambda _message: "handled")
    assert data_of(store, SHARED) == [{"position": 1}]
    assert consumer(store).position() == 2
    assert caplog.records == []


def test_a_consumer_with_no_group_moves_each_group_with_one_message(caplog: pytest.LogCaptureFixture) -> None:
    store = MemoryStore()
    consumer(store).seek(7)
    assert data_of(store, SHARED) == [{"position": 7, "groupSize": 1}]
    assert consumer(store).position() == 8
    assert consumer(store, 1, 2).position() == 8
    assert data_of(store, SHARED) == [{"position": 7, "groupSize": 1}, {"position": 7, "groupSize": 2}]
    assert caplog.messages == [f"the group of 2 starts after position 7 of {SHARED}."]


def test_a_member_moves_only_itself_also_before_its_first_read() -> None:
    store = MemoryStore()
    consumer(store, 1, 2).seek(7)
    assert data_of(store, f"{SHARED}+1of2") == [{"position": 0, "groupStart": 0}, {"position": 7, "groupStart": 0}]
    assert consumer(store, 1, 2).position() == 8
    assert consumer(store, 0, 2).position() == 1


def test_the_log_tells_one_time_that_a_group_goes_on_from_a_position_with_no_group(caplog: pytest.LogCaptureFixture) -> None:
    store = MemoryStore()
    write(store, 200)
    consumer(store, 0, 2).position()
    consumer(store, 1, 2).position()
    [record] = caplog.records
    assert (record.name, record.levelno) == ("ledger", logging.WARNING)
    assert f"the group of 2 starts after position 200 of {SHARED}" in record.getMessage()
    assert "docs/views-and-processes.md" in record.getMessage()


def test_the_log_has_one_line_for_each_start_of_a_group(caplog: pytest.LogCaptureFixture) -> None:
    def start(size: int) -> str:
        return f"the group of {size} starts after position 0 of {SHARED}."

    store = MemoryStore()
    assert consumer(store, 0, 2).position() == 1
    consumer(store, 1, 2).position()
    consumer(store, 0, 2).position()
    assert caplog.messages == [start(2)]
    # A host of the old size starts again during a deploy, so the group of 3 starts two times.
    for size in (3, 2, 3):
        consumer(store, 1, size).position()
    assert caplog.messages == [start(2), start(3), start(2), start(3)]
    assert {record.levelno for record in caplog.records} == {logging.WARNING}


@pytest.mark.parametrize(
    ("member", "size", "message"),
    [
        (2, 2, "A group of 2 has no member 2: the members are from 0 to 1"),
        (-1, 2, "A group of 2 has no member -1: the members are from 0 to 1"),
        (0.5, 2, "A group of 2 has no member 0.5: the members are from 0 to 1"),
        ("1", 2, "A group of 2 has no member 1: the members are from 0 to 1"),
        (None, 2, "Give the member and the size of the group together"),
        (1, None, "Give the member and the size of the group together"),
        (1, 1, "A group of 1 has no member 1: the members are from 0 to 0"),
        (0, 0, "The size of a group is a whole number of 1 or more, not 0"),
        (0, 1.5, "The size of a group is a whole number of 1 or more, not 1.5"),
        (0, "2", "The size of a group is a whole number of 1 or more, not 2"),
    ],
)
def test_a_member_that_the_group_does_not_have_is_refused(member: Any, size: Any, message: str) -> None:
    with pytest.raises(ConfigurationError) as raised:
        consumer(MemoryStore(), member, size)
    assert str(raised.value) == message


def test_the_member_and_the_size_of_one_host_are_optional() -> None:
    store = MemoryStore()
    assert consumer(store, 0).position_stream == SHARED
    assert consumer(store, None, 1).position_stream == SHARED
    assert consumer(store, 2, 3).position_stream == f"{SHARED}+2of3"


@pytest.mark.parametrize("before", [[], [{"position": 5}]], ids=["an empty shared stream", "a position with no group"])
def test_a_member_uses_the_start_of_the_member_that_wrote_it_first(before: list[dict[str, Any]]) -> None:
    class Racing(MemoryStore):
        """Another member starts the group between the read and the first write of this member."""

        raced = True

        def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
            if stream_name == SHARED and not self.raced:
                self.raced = True
                consumer(self, 1, 2).position()
            return super().write(messages, stream_name, expected_version)

    store = Racing()
    for data in before:
        write(store, data["position"])
    position = before[-1]["position"] if before else 0
    store.raced = False
    assert consumer(store, 0, 2).position() == position + 1
    assert store.raced
    # The group has one start, and each member follows it.
    assert data_of(store, SHARED) == [*before, {"position": position, "groupSize": 2}]
    for member in (0, 1):
        assert data_of(store, f"{SHARED}+{member}of2") == [{"position": position, "groupStart": len(before)}]


def test_a_member_starts_again_on_an_empty_message_store() -> None:
    store = MemoryStore()
    write(store, 200)
    member = consumer(store, 0, 2)
    assert member.position() == 201
    store.clear()
    assert member.position() == 1


@pytest.fixture
def runtime() -> Runtime:
    built = account.runtime(MemoryStore())
    for number in (1, 2):
        built.send_command("account.open", id=f"c{number}", data={"accountId": f"g{number}", "customerId": "x"})
    return built


def member(runtime: Runtime, number: int) -> Host:
    return Host(runtime, group_member=number, group_size=2)


def test_rewind_moves_each_member_or_one_member(runtime: Runtime) -> None:
    out = io.StringIO()
    tools = Tools(runtime, out=out)
    assert [member(runtime, number).consume()["skipped"] for number in (0, 1)] == [1, 1]
    tools.rewind("host")
    assert [member(runtime, number).consume()["skipped"] for number in (0, 1)] == [1, 1]
    tools.rewind("host", member(runtime, 1))
    assert [member(runtime, number).consume()["skipped"] for number in (0, 1)] == [0, 1]
    assert out.getvalue().splitlines() == [
        "ledger: the consumers named host start again from the first message",
        "ledger: the consumers named host start again from the first message (only member 1 of 2)",
    ]


def test_streams_lists_the_position_of_each_member(runtime: Runtime) -> None:
    out = io.StringIO()
    for number in (0, 1):
        member(runtime, number).consume()
    Tools(runtime, out=out).streams("account:command+position")
    assert [line.split()[0] for line in out.getvalue().splitlines()[1:]] == [SHARED, f"{SHARED}+0of2", f"{SHARED}+1of2"]
