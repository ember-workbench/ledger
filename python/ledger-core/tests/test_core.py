"""The parts of the core that the conformance suites do not reach."""

from __future__ import annotations

import json
import time
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path

import jsonschema
import pytest

from ledger_core import (
    Command,
    ConfigurationError,
    DovetailPublisher,
    Entity,
    EntityStore,
    Event,
    Handler,
    MemoryPublisher,
    MemoryStore,
    MessageData,
    Model,
    Projection,
    apply,
    contract,
    field,
    handle,
    stream_name,
)
from ledger_core.conformance import account, root
from ledger_core.message import parse_time
from ledger_core.testing import FixedClock
from ledger_core.testing import handle as run_handler

CONTRACT_SCHEMA = json.loads((root() / "contract.schema.json").read_text("utf-8"))


class Line(Model):
    sku = field.string(required=True)
    quantity = field.integer(default=1)


class Order(Model):
    placed_at = field.time()
    due_on = field.date()
    lines = field.value(Line, array=True, default=list)
    tags = field.string(array=True, default=list)
    note = field.json()


def test_fields_round_trip_through_the_stored_form() -> None:
    order = Order(
        placed_at=datetime(2026, 3, 1, 9, 30, 0, 125000, tzinfo=timezone(timedelta(hours=-5))),
        due_on=date(2026, 3, 8),
        lines=[Line(sku="a", quantity=2), Line(sku="b")],
        tags=["gift"],
        note={"text": "ring twice"},
    )
    data = order.to_data()
    assert data == {
        "placedAt": "2026-03-01T14:30:00.125000Z",
        "dueOn": "2026-03-08",
        "lines": [{"sku": "a", "quantity": 2}, {"sku": "b", "quantity": 1}],
        "tags": ["gift"],
        "note": {"text": "ring twice"},
    }
    again = Order.from_data(data)
    assert again == order
    assert again.placed_at.tzinfo == UTC
    assert again.lines[1].quantity == 1


def test_defaults_are_copies() -> None:
    first, second = Order(), Order()
    first.tags.append("x")
    assert second.tags == []


def test_the_json_schema_of_a_model() -> None:
    schema = Order.json_schema()
    assert schema["properties"]["placedAt"] == {"type": "string", "format": "date-time"}
    assert schema["properties"]["lines"]["type"] == "array"
    assert schema["properties"]["lines"]["items"]["required"] == ["sku"]


def test_stream_names() -> None:
    assert stream_name.build("account", "123") == "account-123"
    assert stream_name.build("account", "123", "command") == "account:command-123"
    assert stream_name.category("account:command-123+abc") == "account:command"
    assert stream_name.cardinal_id("account-123+abc") == "123"
    assert stream_name.entity_category("account:command") == "account"


def test_the_contract_matches_its_schema() -> None:
    built = contract(account.runtime(MemoryStore()))
    jsonschema.Draft202012Validator(CONTRACT_SCHEMA).validate(built)
    deposit = next(command for command in built["commands"] if command["type"] == "account.deposit")
    assert deposit["reservation"] == {"category": "depositReference", "field": "depositId"}
    assert deposit["rejections"] == [{"event": "DepositRejected", "reasons": ["not_open", "duplicate_reference"]}]
    assert deposit["schema"]["required"] == ["accountId", "depositId", "amount"]
    deposited = next(event for event in built["events"] if event["type"] == "Deposited")
    assert deposited["schemaVersion"] == 2


def test_a_command_from_the_context_has_no_id_argument() -> None:
    class Redeem(Command):
        type = "test.redeem"
        category = "reward_account"
        id_field = "account_id"
        entity_from = "reward_account"
        needs = ["user"]
        account_id = field.string(required=True)
        points = field.integer(required=True)

    assert Redeem.category == "rewardAccount"
    assert Redeem.all_needs() == ["user", "reward_account"]
    assert Redeem.arguments_schema()["required"] == ["points"]
    assert "accountId" not in Redeem.arguments_schema()["properties"]


def test_topics_are_published_after_a_command() -> None:
    publisher = MemoryPublisher()
    runtime = account.runtime(MemoryStore(), publisher=publisher)
    result = runtime.send_command(
        "account.open", data={"accountId": "a1", "customerId": "c1"}, id="0f8c7d3e-0000-4000-8000-000000000001"
    )
    assert result.status == "accepted"
    [document] = publisher.on(f"ledger.command.{result.command_id}")
    assert document["status"] == "accepted"
    assert document["events"][0]["type"] == "AccountOpened"
    assert publisher.on("ledger.entity.account-a1") == [{"stream": "account-a1", "version": "1"}]


def test_the_dovetail_publisher_sends_json_api_documents() -> None:
    sent: list[tuple[str, dict[str, object]]] = []
    publisher = DovetailPublisher(lambda room, document: sent.append((room, document)))
    publisher.publish("ledger.command.c1", {"commandId": "c1", "status": "accepted"})
    publisher.publish("ledger.entity.account-a1", {"stream": "account-a1", "version": "3"})
    assert sent[0] == (
        "ledger.command.c1",
        {"data": {"type": "ledger-command-results", "id": "c1", "attributes": {"commandId": "c1", "status": "accepted"}}},
    )
    assert sent[1][1]["data"] == {
        "type": "ledger-entity-changes",
        "id": "account-a1",
        "attributes": {"stream": "account-a1", "version": "3"},
    }


def test_a_message_is_built_from_its_stored_form() -> None:
    stored = MessageData(
        type="Deposited",
        data={"accountId": "a1", "depositId": "d1", "value": 7},
        metadata={"schemaVersion": 1, "causationMessageId": "x"},
        stream_name="account-a1",
        position=4,
        global_position=40,
    )
    deposited = account.Deposited.build(stored)
    assert deposited.amount == 7
    assert (deposited.position, deposited.global_position, deposited.stream_name) == (4, 40, "account-a1")
    assert deposited.to_message_data().metadata["schemaVersion"] == 2


def test_the_suites_ship_with_the_package() -> None:
    assert (Path(root()) / "store" / "store.yaml").is_file()


class Marked(Event):
    type = "test.marked"
    name = field.string()


class Board(Entity):
    marks = field.json(default=dict)


class BoardProjection(Projection):
    entity_class = Board

    @apply(Marked)
    def marked(self, board: Board, marked: Marked) -> None:
        board.marks[marked.name] = True


def test_a_json_field_of_a_cached_entity_does_not_change_outside_the_cache() -> None:
    store = MemoryStore()
    boards = EntityStore(store, BoardProjection, "board")
    store.write([Marked(name="a").to_message_data(), Marked(name="b").to_message_data()], "board-1")
    first, _version, _info = boards.fetch("1")
    first.marks["changed by a handler"] = True
    again, _version, _info = boards.fetch("1")
    assert again.marks == {"a": True, "b": True}
    assert [entity.marks for _message, entity in boards.replay("1")] == [{"a": True}, {"a": True, "b": True}]


def test_a_command_with_no_entity_id_is_not_sent() -> None:
    store = MemoryStore()
    runtime = account.runtime(store)
    for data in ({"customerId": "c1"}, {"accountId": "", "customerId": "c1"}):
        with pytest.raises(ConfigurationError, match="Open has no account_id"):
            runtime.send_command("account.open", data=data)
    assert store.read_category("account:command") == []


@pytest.fixture
def toronto(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("TZ", "America/Toronto")
    time.tzset()
    yield
    monkeypatch.undo()
    time.tzset()


def test_a_time_with_no_offset_is_in_utc_on_a_server_in_another_zone(toronto: None) -> None:
    assert Order.from_data({"placedAt": "2026-03-01T14:30:00"}).to_data()["placedAt"] == "2026-03-01T14:30:00.000000Z"
    assert parse_time("2026-03-01T14:30:00") == datetime(2026, 3, 1, 14, 30, tzinfo=UTC)
    assert FixedClock("2026-03-01T14:30:00")() == datetime(2026, 3, 1, 14, 30, tzinfo=UTC)
    assert FixedClock(datetime(2026, 3, 1, 14, 30))() == datetime(2026, 3, 1, 14, 30, tzinfo=UTC)
    assert account.TouchClock.slot(datetime(2026, 3, 1)) == datetime(2026, 3, 1, tzinfo=UTC)
    command = account.Deposit(account_id="a1", deposit_id="d1", amount=5)
    command.time = datetime(2026, 3, 1, 14, 30)
    assert account.AccountHandler(command, account.Account()).time == datetime(2026, 3, 1, 14, 30, tzinfo=UTC)
    assert parse_time("2026-03-01T14:30:00-05:00") == datetime(2026, 3, 1, 19, 30, tzinfo=UTC)


def test_a_model_as_a_default_is_a_copy() -> None:
    class Parcel(Model):
        line = field.value(Line, default=Line(sku="a"))

    first, second = Parcel(), Parcel()
    first.line.quantity = 9
    assert second.line.quantity == 1


def test_a_rejection_with_an_empty_reason_is_a_rejection() -> None:
    class Refused(Event):
        type = "test.refused"
        reason = field.string()

    class Ask(Command):
        type = "test.ask"
        id_field = "board_id"
        board_id = field.string()

    class BoardHandler(Handler):
        category = "board"
        projection = BoardProjection

        @handle(Ask)
        def ask(self, command: Ask, _board: Board) -> None:
            self.reject(Refused, command, reason="")

    result = run_handler(BoardHandler, Ask(board_id="1"))
    assert (result.status, result.reason, result.types) == ("rejected", "", ["test.refused"])


def test_a_nested_transaction_of_the_memory_store_that_fails_keeps_no_write() -> None:
    store = MemoryStore()
    with store.transaction():
        store.write([MessageData(type="Before")], "t-1")
        with pytest.raises(RuntimeError), store.transaction():
            store.write([MessageData(type="Inner")], "t-1")
            raise RuntimeError
        store.write([MessageData(type="After")], "t-1", expected_version=0)
    assert [message.type for message in store.read_stream("t-1")] == ["Before", "After"]
