"""Scribe commands, the result and presenter views, topics and the management commands."""

from __future__ import annotations

import json
import os
import re
import signal
import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import jsonschema
import pytest
from django.conf import settings
from django.core.management import call_command
from django.core.management.base import CommandError
from django.db import transaction
from django.test import Client, override_settings
from ledger_django_testapp.models import PointsBalance
from ledger_django_testapp.support import PUBLISHER, inspect_allowed
from scribe_django.models import CommandChange, CommandLog, CommandRun

import ledger_django
from ledger_core import (
    Clock,
    Consumer,
    DovetailPublisher,
    DuplicateMessageIdError,
    ExpectedVersionError,
    Host,
    MemoryStore,
    MessageData,
    NullPublisher,
    Process,
)
from ledger_core import stream_name as streams
from ledger_core.conformance import points, root
from ledger_django.conf import default_current_user, default_user_id, ledger_settings
from ledger_django.store import DjangoStore


@pytest.fixture(autouse=True)
def clean() -> None:
    DjangoStore().clear()  # The runtime cache stays: the store finds stale entries.
    for model in (CommandChange, CommandLog, CommandRun):
        model.objects.all().delete()
    PUBLISHER.publications.clear()
    PointsBalance.objects.all().delete()


@pytest.fixture
def client() -> Client:
    return Client()


class Run:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self.body = body

    @property
    def result(self) -> dict[str, Any]:
        result: dict[str, Any] = self.body["data"]["attributes"]["result"]
        return result


def run_command(
    client: Client,
    command: str,
    arguments: dict[str, Any] | None = None,
    context: dict[str, Any] | None = None,
    user: str | None = "alice",
    client_id: str | None = None,
) -> Run:
    body = {
        "data": {
            "type": "command-runs",
            "attributes": {"command": command, "arguments": arguments or {}, "context": context or {}},
        }
    }
    headers = {"X-Command-Client-Id": client_id or str(uuid.uuid4())}
    if user:
        headers["X-User"] = user
    response = client.post("/scribe/command-runs", json.dumps(body), content_type="application/vnd.api+json", headers=headers)
    return Run(response.status_code, json.loads(response.content))


def open_account(client: Client, id: str = "a1", user: str = "alice") -> Run:
    return run_command(client, "points.open", {"accountId": id, "owner": user}, user=user)


def get(client: Client, path: str, user: str) -> tuple[int, dict[str, Any]]:
    response = client.get(path, headers={"X-User": user})
    return response.status_code, json.loads(response.content)


def test_a_direct_command_answers_201_with_the_result(client: Client) -> None:
    client_id = str(uuid.uuid4())
    run = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)

    assert run.status == 201
    assert run.result["status"] == "accepted"
    assert [event["type"] for event in run.result["events"]] == ["points.opened"]
    assert run.result["topic"] == f"ledger.command.{client_id}"
    assert run.result["location"] == f"/ledger/commands/{client_id}"

    command = ledger_django.runtime().message_store.message_by_id(client_id)
    assert command is not None
    assert command.stream_name == "points:command-a1"
    assert command.metadata["userId"] == "alice"


def test_the_same_client_id_replays_the_first_answer(client: Client) -> None:
    client_id = str(uuid.uuid4())
    first = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    again = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert again.status == 200
    assert again.body == first.body

    # With no Scribe run (a crash after the write), Ledger's check 1 gives the first result.
    CommandRun.objects.all().delete()
    third = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert third.status == 201
    assert third.result["replayed"] is True
    assert third.result["status"] == "accepted"
    assert len(ledger_django.runtime().message_store.read_stream("points-a1")) == 2


@pytest.mark.parametrize("user", [None, "None"])
def test_a_replay_compares_the_user(client: Client, user: str | None, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(points.Open, "allowed", staticmethod(lambda user, context: True))
    client_id = str(uuid.uuid4())
    ledger_django.runtime().send_command("points.open", id=client_id, data={"accountId": "a1", "owner": "alice"})
    run = run_command(client, "points.open", {"accountId": "a2", "owner": "bob"}, user=user, client_id=client_id)
    assert run.status == 409


def test_the_client_id_of_another_user_is_a_conflict(client: Client) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    run = run_command(client, "points.open", {"accountId": "a1", "owner": "bob"}, user="bob", client_id=client_id)
    assert run.status == 409
    assert run.body["errors"][0]["code"] == "bad-header"
    assert run.body["errors"][0]["source"] == {"header": "X-Command-Client-Id"}


def test_the_entity_id_comes_from_the_context_and_a_rejection_is_a_result(client: Client) -> None:
    open_account(client)
    arguments = {"creditId": "r1", "points": 10}
    first = run_command(client, "points.credit", arguments, {"points_account": "a1"})
    assert first.result["status"] == "accepted"

    second = run_command(client, "points.credit", arguments, {"points_account": "a1"})
    assert second.status == 201
    assert second.result["status"] == "rejected"
    assert second.result["reason"] == "duplicate_reference"
    assert [event["type"] for event in second.result["events"]] == ["points.credit_rejected"]


def test_scribe_checks_the_arguments_the_needs_and_the_policy(client: Client) -> None:
    assert run_command(client, "points.credit", {"creditId": "r1"}, {"points_account": "a1"}).status == 422
    assert run_command(client, "points.credit", {"creditId": "r1", "points": 5}).status == 422
    assert run_command(client, "points.open", {"accountId": "a1", "owner": "x"}, user=None).status == 403
    assert ledger_django.runtime().message_store.read_category("points:command") == []


def test_an_async_command_is_pending_until_the_host_handles_it(client: Client) -> None:
    open_account(client)
    run_command(client, "points.credit", {"creditId": "r1", "points": 10}, {"points_account": "a1"})
    client_id = str(uuid.uuid4())
    run = run_command(client, "points.debit", {"debitId": "d1", "points": 4}, {"points_account": "a1"}, client_id=client_id)
    # Scribe answers 201 for each run. The status of the result is pending.
    assert run.result["status"] == "pending"
    assert get(client, f"/ledger/commands/{client_id}", "alice")[1]["status"] == "pending"

    counts = Host(ledger_django.runtime()).run_once()
    assert counts["handled"] == 1

    status, body = get(client, f"/ledger/commands/{client_id}", "alice")
    assert status == 200
    assert body["status"] == "accepted"
    assert [event["type"] for event in body["events"]] == ["points.debited"]
    assert [payload["status"] for payload in PUBLISHER.on(f"ledger.command.{client_id}")] == ["accepted"]


def test_the_result_of_a_command_is_only_for_its_user(client: Client) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert get(client, f"/ledger/commands/{client_id}", "bob")[0] == 404
    assert get(client, f"/ledger/commands/{uuid.uuid4()}", "alice")[0] == 404


def test_a_presenter_has_a_policy(client: Client) -> None:
    open_account(client)
    status, body = get(client, "/ledger/presenters/points_account/a1", "alice")
    assert status == 200
    assert body["data"] == {"balance": 0, "status": "open"}
    assert body["streamName"] == "points-a1"
    assert body["version"] == "1"

    assert get(client, "/ledger/presenters/points_account/a1", "bob")[0] == 403
    assert get(client, "/ledger/presenters/nothing/a1", "alice")[0] == 404


@pytest.mark.parametrize("user", [None, "", "None"])
def test_the_policy_compares_the_user_of_a_command(user: Any) -> None:
    result = ledger_django.runtime().send_command("points.open", data={"accountId": "a1", "owner": "alice"})
    assert ledger_django.command_allowed(user, result.command_id) is False
    assert ledger_django.authorize_topic(user, f"ledger.command.{result.command_id}") is False


def test_the_topic_policy_for_dovetail(client: Client) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)

    assert ledger_django.authorize_topic("alice", f"ledger.command.{client_id}") is True
    assert ledger_django.authorize_topic("bob", f"ledger.command.{client_id}") is False
    assert ledger_django.authorize_topic("alice", "ledger.entity.points-a1") is True
    assert ledger_django.authorize_topic("bob", "ledger.entity.points-a1") is False
    assert ledger_django.authorize_topic("alice", "ledger.entity.points-a1", "write") is False
    assert ledger_django.authorize_topic("alice", "note:1") is None


def test_a_rolled_back_request_leaves_no_state_in_the_cache() -> None:
    runtime = ledger_django.runtime()

    class Rollback(Exception):
        pass

    with pytest.raises(Rollback), transaction.atomic():
        runtime.send_command("points.open", data={"accountId": "a3", "owner": "alice"})
        runtime.send_command("points.credit", data={"accountId": "a3", "creditId": "r1", "points": 50})
        raise Rollback

    result = runtime.send_command("points.open", data={"accountId": "a3", "owner": "bob"})
    assert result.status == "accepted"
    entity, version, _info = runtime.store_for("points").fetch("a3")
    assert (entity.owner, entity.balance, version) == ("bob", 0, 1)


def test_topics_are_published_after_the_commit() -> None:
    publications = PUBLISHER.publications
    with transaction.atomic():
        ledger_django.runtime().send_command("points.open", data={"accountId": "a2", "owner": "alice"})
        assert publications == []
    topics = ["ledger.command." if topic.startswith("ledger.command.") else topic for topic, _payload in publications]
    assert topics == ["ledger.command.", "ledger.entity.points-a2"]


def test_a_publisher_that_fails_after_the_commit_does_not_fail_the_request(caplog: pytest.LogCaptureFixture) -> None:
    published: list[str] = []

    class Failing:
        def publish(self, topic: str, payload: dict[str, Any]) -> None:
            published.append(topic.split(".")[1])
            raise RuntimeError("the publisher is down")

    with override_settings(LEDGER={**settings.LEDGER, "PUBLISHER": Failing()}):
        with transaction.atomic():
            ledger_django.runtime().send_command("points.open", data={"accountId": "a10", "owner": "alice"})
            assert published == []
        assert published == ["command", "entity"]
        ledger_django.runtime().send_command("points.open", data={"accountId": "a11", "owner": "alice"})
        assert published == ["command", "entity"] * 2
    assert caplog.text.count("[ledger] publish failed: the publisher is down") == 4
    assert DjangoStore().stream_version("points-a10") == DjangoStore().stream_version("points-a11") == 1


def test_the_dovetail_publisher_sends_json_api_documents() -> None:
    sent: list[tuple[str, dict[str, Any]]] = []
    publisher = DovetailPublisher(lambda room, document: sent.append((room, document)))
    publisher.publish("ledger.command.c1", {"status": "accepted"})
    assert sent == [
        ("ledger.command.c1", {"data": {"type": "ledger-command-results", "id": "c1", "attributes": {"status": "accepted"}}})
    ]


def test_the_scribe_catalog_has_the_ledger_commands(client: Client) -> None:
    status, body = get(client, "/scribe/commands", "alice")
    assert status == 200
    commands = {command["id"]: command["attributes"] for command in body["data"]}

    assert sorted(commands) == ["points.credit", "points.debit", "points.open"]
    assert commands["points.credit"]["title"] == "Credit points"
    assert commands["points.credit"]["needs"] == ["points_account"]
    assert "accountId" not in commands["points.credit"]["arguments"]["properties"]
    assert sorted(commands["points.credit"]["arguments"]["required"]) == ["creditId", "points"]


def test_the_contract_command_writes_the_contract(tmp_path: Path) -> None:
    path = tmp_path / "ledger-contract.json"
    call_command("ledger_contract", output=str(path), stdout=open("/dev/null", "w"))  # noqa: SIM115
    contract = json.loads(path.read_text("utf-8"))
    assert len(contract["commands"]) == 3
    assert contract["server"].startswith("ledger-django ")


def test_the_contract_matches_its_schema(tmp_path: Path) -> None:
    path = tmp_path / "ledger-contract.json"
    call_command("ledger_contract", output=str(path), stdout=open("/dev/null", "w"))  # noqa: SIM115
    contract = json.loads(path.read_text("utf-8"))
    schema = json.loads((root() / "contract.schema.json").read_text("utf-8"))
    jsonschema.Draft202012Validator(schema).validate(contract)

    commands = {command["type"]: command for command in contract["commands"]}
    assert commands["points.credit"]["reservation"] == {"category": "creditReference", "field": "creditId"}
    assert commands["points.credit"]["entityFrom"] == "points_account"
    assert "entityFrom" not in commands["points.open"]
    assert commands["points.debit"]["mode"] == "async"


def test_the_consume_command_reads_each_category_once(client: Client) -> None:
    open_account(client)
    run_command(client, "points.credit", {"creditId": "r1", "points": 10}, {"points_account": "a1"})
    run_command(client, "points.debit", {"debitId": "d1", "points": 4}, {"points_account": "a1"})
    out = _Output()
    call_command("ledger_consume", once=True, name="test", stdout=out)
    assert "handled: 1" in out.text
    entity, _version, _info = ledger_django.runtime().store_for("points").fetch("a1")
    assert entity.balance == 6


def test_an_inline_view_writes_in_the_transaction_of_the_events(client: Client) -> None:
    open_account(client, "a5")
    run_command(client, "points.credit", {"creditId": "r5", "points": 30}, {"points_account": "a5"})
    row = PointsBalance.objects.get(account_id="a5")
    assert (row.balance, row.version) == (30, 2)

    runtime = ledger_django.runtime()
    with pytest.raises(RuntimeError), transaction.atomic():
        runtime.send_command("points.open", data={"accountId": "a6", "owner": "alice"})
        assert PointsBalance.objects.filter(account_id="a6").exists()
        raise RuntimeError("roll back")
    assert not PointsBalance.objects.filter(account_id="a6").exists()


def test_the_rebuild_command_rebuilds_a_view(client: Client) -> None:
    open_account(client, "a7")
    run_command(client, "points.credit", {"creditId": "r7", "points": 12}, {"points_account": "a7"})
    PointsBalance.objects.update(balance=999)
    out = _Output()
    call_command("ledger_rebuild", "points_balances", stdout=out)
    assert "2 events applied to points_balances" in out.text
    assert PointsBalance.objects.get(account_id="a7").balance == 12


def test_the_inspection_commands_read_the_streams(client: Client) -> None:
    open_account(client, "a8")
    run_command(client, "points.credit", {"creditId": "r8", "points": 5}, {"points_account": "a8"})

    out = _Output()
    call_command("ledger_streams", "points", stdout=out)
    assert re.search(r"points-a8\s+3\s+ledger.handled", out.text)
    out = _Output()
    call_command("ledger_read", "points-a8", position=2, stdout=out)
    assert [json.loads(line)["type"] for line in out.text.splitlines()] == ["points.credited", "ledger.handled"]
    out = _Output()
    call_command("ledger_replay", "points-a8", stdout=out)
    assert json.loads(out.text.splitlines()[-1])["entity"]["balance"] == 5
    out = _Output()
    call_command("ledger_snapshots_drop", "points", "a8", stdout=out)
    assert out.text == "ledger: dropped the snapshots of 0 entities\n"


def test_the_conformance_command_runs_the_store_suite() -> None:
    with pytest.raises(CommandError):
        call_command("ledger_conformance", stdout=_Output())
    out = _Output()
    call_command("ledger_conformance", yes=True, stdout=out)
    assert re.search(r"^ledger: \d+ passed, 0 failed", out.text, re.M), out.text


def test_the_inspect_routes_are_for_the_allowed_users(client: Client) -> None:
    open_account(client, "a9")
    run_command(client, "points.credit", {"creditId": "r9", "points": 4}, {"points_account": "a9"})

    assert client.get("/ledger/inspect/streams/points-a9", headers={"X-User": "alice"}).status_code == 403
    body = client.get("/ledger/inspect/streams/points-a9?position=2", headers={"X-User": "admin"}).json()
    assert [message["type"] for message in body["messages"]] == ["points.credited", "ledger.handled"]
    assert body["messages"][0]["position"] == "2"
    assert [row["entity"]["balance"] for row in body["entities"]] == [0, 0, 4, 4]

    body = client.get("/ledger/inspect/streams/points:command-a9", headers={"X-User": "admin"}).json()
    assert [message["type"] for message in body["messages"]] == ["points.open", "points.credit"]
    assert body["entities"] is None

    body = client.get("/ledger/inspect/categories/points", headers={"X-User": "admin"}).json()
    assert [(row["streamName"], row["version"]) for row in body["streams"]] == [("points-a9", "3")]
    assert client.get("/ledger/inspect/streams/points-a9?limit=x", headers={"X-User": "admin"}).status_code == 400


def test_the_host_has_the_command_consumers() -> None:
    host = Host(ledger_django.runtime())
    assert [consumer.category for consumer, _handle in host.consumers] == ["points:command"]


def test_the_rewind_command_moves_the_consumers_with_the_name() -> None:
    store = ledger_django.runtime().message_store
    Consumer(store, "points:command", name="host").seek(7)
    out = _Output()
    call_command("ledger_rewind", "host", stdout=out)
    assert Consumer(store, "points:command", name="host").position() == 1
    assert "the consumers named host start again" in out.text


def test_the_rewind_command_moves_one_member_of_a_group() -> None:
    out = _Output()
    call_command("ledger_rewind", "host", group_member=1, group_size=2, stdout=out)
    assert "named host start again from the first message (only member 1 of 2)" in out.text
    stream = "points:command+position-host+1of2"
    saved = ledger_django.runtime().message_store.last_message(stream)
    assert saved is not None
    assert saved.data["position"] == 0
    for options in ({"group_member": 1}, {"group_size": 2}):
        for command in (["ledger_rewind", "host"], ["ledger_consume", "--once"]):
            with pytest.raises(CommandError, match="Give --group-member and --group-size together"):
                call_command(*command, stdout=out, **options)
    with pytest.raises(CommandError, match="A group of 2 has no member 2"):
        call_command("ledger_consume", "--once", group_member=2, group_size=2, stdout=out)


def test_the_consume_command_runs_until_sigterm(monkeypatch: pytest.MonkeyPatch) -> None:
    runs: list[float] = []

    def run(host: Host, interval: float) -> None:
        runs.append(interval)
        os.kill(os.getpid(), signal.SIGTERM)
        assert host._stopped.wait(5)

    monkeypatch.setattr(Host, "run", run)
    handlers = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}
    try:
        with override_settings(LEDGER={**settings.LEDGER, "POLL_INTERVAL": "0.5"}):
            call_command("ledger_consume", stdout=_Output())
    finally:
        for number, handler in handlers.items():
            signal.signal(number, handler)
    assert runs == [0.5]


def test_the_settings_have_defaults() -> None:
    with override_settings(LEDGER={}):
        options = ledger_settings()
        store = options.store()
    assert isinstance(store, DjangoStore)
    assert store.using == options.database == "default"
    assert options.handlers == options.presenters == options.views == options.processes == options.clocks == []
    assert isinstance(options.publisher, NullPublisher)
    assert (options.current_user, options.user_id) == (default_current_user, default_user_id)
    assert (options.max_attempts, options.poll_interval, options.clock) == (3, 0.1, None)
    assert options.inspect_allowed("admin") is False


def test_the_default_user_id_comes_from_the_actor_of_scribe() -> None:
    users = [None, SimpleNamespace(pk=None), SimpleNamespace(pk=7), SimpleNamespace(pk="None")]
    with override_settings(SCRIBE={}):
        assert [default_user_id(user) for user in users] == [None, None, "7", "None"]
    with override_settings(SCRIBE={"ACTOR": lambda user: user.sub}):
        assert default_user_id(SimpleNamespace(pk=None, sub="a|1")) == "a|1"


def test_the_settings_take_objects_and_paths() -> None:
    made = MemoryStore()
    given = {
        "HANDLERS": [points.PointsHandler],
        "PROCESSES": ["ledger_core.Process"],
        "CLOCKS": ["ledger_core.Clock"],
        "DATABASE": "other",
        "STORE": made,
        "CURRENT_USER": "ledger_django_testapp.support.inspect_allowed",
        "USER_ID": str,
        "MAX_ATTEMPTS": "5",
    }
    with override_settings(LEDGER=given):
        options = ledger_settings()
    assert options.store() is options.store() is made
    assert (options.handlers, options.processes, options.clocks) == ([points.PointsHandler], [Process], [Clock])
    assert (options.current_user, options.user_id, options.max_attempts) == (inspect_allowed, str, 5)
    with override_settings(LEDGER={"STORE": "ledger_core.MemoryStore", "DATABASE": "other"}):
        assert isinstance(ledger_settings().store(), MemoryStore)
    with override_settings(LEDGER={"DATABASE": "other"}):
        store = ledger_settings().store()
        assert isinstance(store, DjangoStore) and store.using == "other"


def test_a_write_that_breaks_a_unique_index_gives_a_ledger_error(monkeypatch: pytest.MonkeyPatch) -> None:
    store = DjangoStore()
    real_hash = streams.group_hash
    first = MessageData(type="First")

    def race(stream: str, message: MessageData) -> None:
        """Writes `first` after the checks of the write of `message`, before its insert."""

        def group_hash(value: str | None) -> int:
            monkeypatch.setattr(streams, "group_hash", real_hash)
            store.write([first], "race-1")
            return real_hash(value)

        monkeypatch.setattr(streams, "group_hash", group_hash)
        store.write([message], stream)

    with pytest.raises(ExpectedVersionError, match="A write to race-1 had a version conflict"):
        race("race-1", MessageData(type="Second"))
    with pytest.raises(DuplicateMessageIdError, match="UNIQUE constraint failed: ledger_messages.message_id"):
        race("other-1", MessageData(type="Second", id=first.id))


def test_a_write_of_no_messages_gives_the_version() -> None:
    store = DjangoStore()
    assert store.write([], "empty-1") == -1
    assert store.write([MessageData(type="One"), MessageData(type="Two")], "empty-1") == 1
    assert store.write([], "empty-1", expected_version=1) == 1


class _Output:
    def __init__(self) -> None:
        self.text = ""

    def write(self, text: str) -> None:
        self.text += text

    def flush(self) -> None:
        pass


def test_the_clock_setting_gives_the_time_of_the_runtime() -> None:
    moment = datetime(2026, 3, 1, 10, tzinfo=UTC)
    with override_settings(LEDGER={**settings.LEDGER, "CLOCK": lambda: moment}):
        ledger_django.reset()
        try:
            runtime = ledger_django.runtime()
            assert runtime.clock() == moment
            result = runtime.send_command("points.open", data={"accountId": "c1", "owner": "alice"})
            command = runtime.message_store.message_by_id(result.command_id)
            assert command is not None
            assert command.metadata["commandTime"] == "2026-03-01T10:00:00.000Z"
        finally:
            ledger_django.reset()
    ledger_django.reset()
