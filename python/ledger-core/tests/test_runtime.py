"""The consumer, the runtime and the entity store: the branches that the suites do not reach."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

import pytest

from ledger_core import (
    ConfigurationError,
    Consumer,
    EntityStore,
    ExpectedVersionError,
    Host,
    MemoryStore,
    MessageData,
    Rejection,
    Runtime,
    contract,
    to_cloud_event,
)
from ledger_core.conformance import account, points


def positions(store: MemoryStore, consumer: Consumer) -> list[int]:
    return [message.data["position"] for message in store.read_stream(consumer.position_stream)]


def test_a_consumer_reads_in_batches_and_writes_its_position_at_each_interval() -> None:
    store = MemoryStore()
    store.write([MessageData(type=str(index)) for index in range(7)], "a-1")
    consumer = Consumer(store, "a", batch_size=2, position_interval=3)
    seen: list[str] = []

    def handle(message: MessageData) -> str:
        seen.append(message.type)
        return "even" if int(message.type) % 2 == 0 else "odd"

    assert consumer.run_once(handle) == {"even": 4, "odd": 3}
    assert seen == ["0", "1", "2", "3", "4", "5", "6"]
    assert positions(store, consumer) == [3, 6, 7]
    assert consumer.run_once(handle) == {}
    assert positions(store, consumer) == [3, 6, 7]


@pytest.mark.parametrize(("stop", "written"), [(0, []), (1, [1]), (3, [3]), (4, [3, 4])])
def test_a_consumer_stops_before_an_unfinished_message(stop: int, written: list[int]) -> None:
    store = MemoryStore()
    store.write([MessageData(type=str(index)) for index in range(6)], "a-1")
    consumer = Consumer(store, "a", batch_size=2, position_interval=3)
    counts = consumer.run_once(lambda message: "unfinished" if message.type == str(stop) else "handled")
    assert counts == ({"handled": stop, "unfinished": 1} if stop else {"unfinished": 1})
    assert positions(store, consumer) == written
    seen: list[str] = []
    consumer.run_once(lambda message: seen.append(message.type) or "handled")
    assert seen == [str(index) for index in range(stop, 6)]


def test_an_inline_view_needs_a_store_with_transactions() -> None:
    class Plain(MemoryStore):
        def capabilities(self) -> list[str]:
            return []

    with pytest.raises(ConfigurationError, match="Inline views need"):
        account.runtime(Plain())
    runtime = Runtime(Plain(), handlers=[account.AccountHandler], views=[account.AccountActivity])
    assert runtime.max_attempts == 3
    assert runtime.rebuild_view("account_activity") == 0


def test_the_runtime_names_what_it_does_not_have() -> None:
    runtime = account.runtime(MemoryStore())
    assert runtime.result("none").status == "not_found"
    assert runtime.consume_command(MessageData(type="other", stream_name="account:command-1", position=0)) == "ignored"
    for call in (runtime.view_named, runtime.process_named, runtime.clock_named, runtime.store_for):
        with pytest.raises(ConfigurationError, match="nothing"):
            call("nothing")


def test_a_conflict_in_each_attempt_leaves_the_command_unfinished() -> None:
    store = MemoryStore()
    runtime = account.runtime(store, max_attempts=2)
    runtime.before_entity_write = lambda stream: store.write([MessageData(type="Other")], stream) and None
    result = runtime.send_command("account.open", data={"accountId": "a1", "customerId": "c"}, id="c1")
    assert (result.status, result.attempts, result.events) == ("unfinished", 2, [])
    [command] = store.read_stream("account:command-a1")
    assert runtime.consume_command(command) == "unfinished"
    runtime.before_entity_write = None
    # The next command first handles the earlier command of its entity.
    result = runtime.send_command("account.deposit", data={"accountId": "a1", "depositId": "d", "amount": 5})
    assert (result.status, result.attempts) == ("accepted", 2)
    assert runtime.result("c1").status == "accepted"
    assert runtime.consume_command(command) == "skipped"


def test_a_consumed_command_does_not_handle_the_next_one() -> None:
    runtime = account.runtime(MemoryStore())
    runtime.send_command("account.open", data={"accountId": "a1", "customerId": "c"}, id="c1", mode="async")
    runtime.send_command("account.open", data={"accountId": "a1", "customerId": "c"}, id="c2", mode="async")
    [first, _second] = runtime.message_store.read_stream("account:command-a1")
    assert runtime.consume_command(first) == "handled"
    assert (runtime.result("c1").status, runtime.result("c2").status) == ("accepted", "pending")


def test_send_command_takes_the_id_the_mode_and_the_metadata() -> None:
    runtime = account.runtime(MemoryStore())
    command = account.Open(account_id="a1", customer_id="c")
    command.metadata = {"userId": "u0", "replyStreamName": "r-1"}
    metadata = {"userId": "u1", "commandTime": "2026-01-01T01:00:00+01:00"}
    assert runtime.send_command(command, id="c1", mode="async", metadata=metadata).status == "pending"
    stored = runtime.message_store.message_by_id("c1")
    assert stored is not None
    assert stored.metadata == {"userId": "u1", "replyStreamName": "r-1", "commandTime": "2026-01-01T00:00:00.000Z"}
    again = runtime.send_command(command, id="c1")
    assert (again.status, again.replayed) == ("pending", True)
    assert Host(runtime).consume()["handled"] == 1
    assert runtime.result("c1").status == "accepted"


def test_a_rebuild_reads_each_batch_and_moves_the_consumer_of_an_async_view() -> None:
    store = MemoryStore()
    runtime = account.runtime(store)
    deposit = account.Deposited(account_id="a1", deposit_id="d", amount=1)
    store.write([deposit.to_message_data() for _index in range(1500)], "account-a1")
    store.write([MessageData(type="Other")], "other-1")
    assert runtime.rebuild_view("account_activity") == 1500
    assert Consumer(store, "account", name="account_activity").position() == 1501
    assert runtime.rebuild_view("account_balances") == 1500
    assert store.last_message("account:position-account_balances") is None


class CountingStore(MemoryStore):
    """Counts the reads of streams, and can refuse the snapshots."""

    def __init__(self, refuse: bool = False) -> None:
        super().__init__()
        self.reads: list[tuple[str, int]] = []
        self.refuse = refuse

    def read_stream(self, stream_name: str, position: int = 0, batch_size: int = 1000) -> list[MessageData]:
        self.reads.append((stream_name, position))
        return super().read_stream(stream_name, position, batch_size)

    def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
        if self.refuse and ":snapshot-" in stream_name:
            raise ExpectedVersionError("refused")
        return super().write(messages, stream_name, expected_version)


def deposits(count: int, amount: int = 1) -> list[MessageData]:
    return [account.Deposited(account_id="a1", deposit_id="d", amount=amount).to_message_data() for _index in range(count)]


def entity_store(store: MemoryStore, **options: Any) -> EntityStore:
    return EntityStore(store, account.AccountProjection, "account", batch_size=4, **options)


def test_the_entity_store_reads_from_its_cache_then_from_a_snapshot() -> None:
    store = CountingStore()
    entities = entity_store(store)
    assert entities.fetch("a1")[1:] == (None, entities.fetch("a1")[2])
    store.write(deposits(12), "account-a1")

    entity, version, info = entities.fetch("a1")
    assert (entity.balance, version, info.snapshot_used, info.snapshot_version) == (12, 11, False, 11)
    assert len(store.read_stream("account:snapshot-a1")) == 1

    store.reads.clear()
    store.write(deposits(5), "account-a1")
    entity, version, info = entities.fetch("a1")
    assert (entity.balance, version, info.snapshot_used, info.snapshot_version) == (17, 16, False, 11)
    assert store.reads == [("account-a1", 11), ("account-a1", 15)]

    entity, version, info = entities.fetch("a1", use_cache=False)
    assert (entity.balance, version, info.snapshot_used, info.snapshot_version) == (17, 16, True, 11)
    assert entities.fetch("a1", use_cache=False, snapshots=False)[2].snapshot_used is False
    assert entities.fetch("a1", use_cache=False, schema_version=2)[2].snapshot_used is False
    assert len(store.read_stream("account:snapshot-a1")) == 1


def test_a_snapshot_with_no_newer_event_goes_into_the_cache() -> None:
    store = CountingStore()
    store.write(deposits(10), "account-a1")
    entity_store(store).fetch("a1")
    entities = entity_store(store)
    assert entities.fetch("a1")[2].snapshot_used is True
    store.reads.clear()
    entity, version, info = entities.fetch("a1")
    assert (entity.balance, version, info.snapshot_used, info.snapshot_version) == (10, 9, False, 9)
    assert store.reads == [("account-a1", 9)]


def test_a_stale_entry_of_the_cache_is_read_again() -> None:
    store = CountingStore()
    entities = entity_store(store, snapshots=False)
    store.write(deposits(3), "account-a1")
    entities.fetch("a1")
    store.clear()
    assert entities.fetch("a1")[1] is None
    assert entities.cache.get("account-a1") is None
    store.write(deposits(3, amount=2), "account-a1")
    assert entities.fetch("a1")[0].balance == 6
    store.clear()
    store.write(deposits(3, amount=5), "account-a1")
    assert entities.fetch("a1")[0].balance == 15


def test_a_snapshot_that_is_not_written_does_not_fail_the_read(caplog: pytest.LogCaptureFixture) -> None:
    store = CountingStore(refuse=True)
    store.write(deposits(10), "account-a1")
    with caplog.at_level(logging.WARNING):
        assert entity_store(store).fetch("a1")[0].balance == 10
    assert "the snapshot of account-a1 was not written: refused" in caplog.text


def test_the_replay_reads_each_batch() -> None:
    store = MemoryStore()
    store.write(deposits(9), "account-a1")
    assert [entity.balance for _message, entity in entity_store(store).replay("a1")] == list(range(1, 10))


def test_the_contract_of_the_points_domain() -> None:
    runtime = Runtime(MemoryStore(), handlers=[points.PointsHandler], presenters=[points.PRESENTER])
    built = contract(runtime, "test 1")
    assert list(built) == ["format", "server", "commands", "events", "presenters", "topics"]
    assert (built["format"], built["server"]) == (1, "test 1")
    credit = built["commands"][1]
    assert {key: value for key, value in credit.items() if key not in ("fields", "schema")} == {
        "type": "points.credit",
        "category": "points",
        "idField": "accountId",
        "mode": "direct",
        "rejections": [{"event": "points.credit_rejected", "reasons": ["not_open", "duplicate_reference"]}],
        "title": "Credit points",
        "entityFrom": "points_account",
        "reservation": {"category": "creditReference", "field": "creditId"},
    }
    assert list(credit) == [
        "type",
        "category",
        "idField",
        "mode",
        "fields",
        "schema",
        "rejections",
        "title",
        "entityFrom",
        "reservation",
    ]
    assert "reservation" not in built["commands"][0]
    assert [event["type"] for event in built["events"]] == [
        "points.opened",
        "points.credited",
        "points.debited",
        "points.credit_rejected",
        "points.debit_rejected",
    ]
    fields = [{"name": "balance", "type": "integer"}, {"name": "status", "type": "string"}]
    assert built["presenters"] == [{"name": "points_account", "category": "points", "fields": fields}]
    assert built["topics"] == {"command": "ledger.command.{id}", "entity": "ledger.entity.{streamName}"}
    assert "title" not in contract(account.runtime(MemoryStore()))["commands"][0]
    assert contract(runtime)["server"].startswith("ledger-py-core ")


def test_the_contract_has_an_event_of_two_commands_one_time(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(points.Open, "rejects", [Rejection(points.DebitRejected, ["closed"])])
    built = contract(Runtime(MemoryStore(), handlers=[points.PointsHandler]))
    assert [event["type"] for event in built["events"]].count("points.debit_rejected") == 1


def test_the_result_of_a_command_has_only_the_events_of_its_entity() -> None:
    store = MemoryStore()
    runtime = account.runtime(store)
    runtime.send_command("account.open", data={"accountId": "a1", "customerId": "c"}, id="c1")
    store.write([MessageData(type="Copy", metadata={"causationMessageId": "c1"})], "copies-1")
    assert [event.type for event in runtime.result("c1").events] == ["AccountOpened"]


def test_a_cloud_event_has_no_empty_attribute() -> None:
    message = MessageData(type="A", id="1", metadata={"schemaVersion": 2, "correlationStreamName": "t-1"})
    assert to_cloud_event(message, "s") == {
        "specversion": "1.0",
        "id": "1",
        "source": "s",
        "type": "A",
        "datacontenttype": "application/json",
        "data": {},
        "ledgercorrelation": "t-1",
        "ledgerschemaversion": "2",
    }
