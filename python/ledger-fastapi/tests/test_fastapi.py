"""Scribe commands, the result and presenter routes, topics and the command line."""

from __future__ import annotations

import json
import re
import subprocess
import sys
import uuid
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import jsonschema
import pytest
from fastapi import FastAPI, Header
from fastapi.testclient import TestClient
from ledger_fastapi_testsupport import engine_for
from scribe_fastapi import Registry, Scribe
from scribe_fastapi.models import Base as ScribeBase
from scribe_fastapi.models import CommandRun
from sqlalchemy import BigInteger, Integer, String, create_engine, delete, select, update
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker
from sqlalchemy.schema import CreateTable

from ledger_core import (
    ConfigurationError,
    Consumer,
    DuplicateMessageIdError,
    ExpectedVersionError,
    MemoryPublisher,
    MessageData,
    Presenter,
    View,
    apply,
)
from ledger_core import stream_name as streams
from ledger_core.conformance import points, root
from ledger_fastapi import Ledger, SqlAlchemyStore, ledger_tables
from ledger_fastapi.cli import main

ENGINE = engine_for("sqlite")
SESSIONS = sessionmaker(ENGINE)
ScribeBase.metadata.create_all(ENGINE)
PUBLISHER = MemoryPublisher()


class Base(DeclarativeBase):
    pass


class PointsBalance(Base):
    """A table of the app for an inline view."""

    __tablename__ = "points_balances"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[str] = mapped_column(String(100), unique=True)
    balance: Mapped[int] = mapped_column(Integer)
    version: Mapped[int] = mapped_column(BigInteger)


Base.metadata.create_all(ENGINE)


class Balances(View):
    """An inline view. It writes in the session of the events: the bound session of the store."""

    view_name = "points_balances"
    reads = ("points",)
    mode = "inline"

    @classmethod
    def clear(cls) -> None:
        cls.session().execute(delete(PointsBalance))

    @staticmethod
    def session() -> Session:
        session = ledger.store.bound_session  # type: ignore[attr-defined]
        assert session is not None, "a view writes in a transaction of the store"
        return session  # type: ignore[no-any-return]

    def _change(self, event: points.Credited | points.Debited, points_change: int) -> None:
        row = self.session().scalars(select(PointsBalance).where(PointsBalance.account_id == event.account_id)).one()
        if row.version < (event.position or 0):
            row.balance += points_change
            row.version = event.position or 0
            self.session().flush()

    @apply(points.Opened)
    def opened(self, opened: points.Opened) -> None:
        self.session().add(PointsBalance(account_id=opened.account_id, balance=0, version=0))
        self.session().flush()

    @apply(points.Credited)
    def credited(self, credited: points.Credited) -> None:
        self._change(credited, credited.points)

    @apply(points.Debited)
    def debited(self, debited: points.Debited) -> None:
        self._change(debited, -debited.points)


def current_user(x_user: str | None = Header(default=None)) -> str | None:
    return x_user or None


ledger = Ledger(
    session_factory=SESSIONS,
    handlers=[points.PointsHandler],
    presenters=[points.PRESENTER],
    views=[Balances],
    get_user=current_user,
    publisher=PUBLISHER,
    inspect_allowed=lambda user: user == "admin",
)
scribe = Scribe(
    session_factory=SESSIONS, get_user=current_user, actor=lambda user: "" if user is None else str(user), registry=Registry()
)
ledger.register(scribe)
app = FastAPI()
scribe.mount(app, prefix="/scribe")
ledger.mount(app, prefix="/ledger")


@pytest.fixture(autouse=True)
def clean() -> None:
    ledger.store.clear()  # type: ignore[attr-defined]  # The runtime cache stays: the store finds stale entries.
    with SESSIONS() as session:
        session.execute(delete(CommandRun))
        session.execute(delete(PointsBalance))
        session.commit()
    PUBLISHER.publications.clear()


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as client:
        yield client


class Run:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status = status
        self.body = body

    @property
    def result(self) -> dict[str, Any]:
        result: dict[str, Any] = self.body["data"]["attributes"]["result"]
        return result


def run_command(
    client: TestClient,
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
    headers = {"Content-Type": "application/vnd.api+json", "X-Command-Client-Id": client_id or str(uuid.uuid4())}
    if user:
        headers["X-User"] = user
    response = client.post("/scribe/command-runs", content=json.dumps(body), headers=headers)
    return Run(response.status_code, response.json())


def open_account(client: TestClient, id: str = "a1", user: str = "alice") -> Run:
    return run_command(client, "points.open", {"accountId": id, "owner": user}, user=user)


def get(client: TestClient, path: str, user: str) -> tuple[int, dict[str, Any]]:
    response = client.get(path, headers={"X-User": user})
    return response.status_code, response.json()


def test_a_direct_command_answers_201_with_the_result(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    run = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)

    assert run.status == 201
    assert run.result["status"] == "accepted"
    assert [event["type"] for event in run.result["events"]] == ["points.opened"]
    assert run.result["topic"] == f"ledger.command.{client_id}"
    assert run.result["location"] == f"/ledger/commands/{client_id}"

    command = ledger.store.message_by_id(client_id)
    assert command is not None
    assert command.stream_name == "points:command-a1"
    assert command.metadata["userId"] == "alice"


def test_the_events_commit_with_the_scribe_run(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    with SESSIONS() as session:
        assert session.query(CommandRun).filter_by(client_id=client_id).count() == 1


def test_the_same_client_id_replays_the_first_answer(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    first = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    again = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert again.status == 200
    assert again.body == first.body

    # With no Scribe run (a crash after the write), Ledger's check 1 gives the first result.
    with SESSIONS() as session:
        session.execute(delete(CommandRun))
        session.execute(delete(PointsBalance))
        session.commit()
    third = run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert third.status == 201
    assert third.result["replayed"] is True
    assert third.result["status"] == "accepted"
    assert len(ledger.store.read_stream("points-a1")) == 2


@pytest.mark.parametrize("user", [None, "None"])
def test_a_replay_compares_the_user(client: TestClient, user: str | None, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(points.Open, "allowed", staticmethod(lambda user, context: True))
    client_id = str(uuid.uuid4())
    ledger.runtime.send_command("points.open", id=client_id, data={"accountId": "a1", "owner": "alice"})
    run = run_command(client, "points.open", {"accountId": "a2", "owner": "bob"}, user=user, client_id=client_id)
    assert run.status == 409


def test_the_client_id_of_another_user_is_a_conflict(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    run = run_command(client, "points.open", {"accountId": "a1", "owner": "bob"}, user="bob", client_id=client_id)
    assert run.status == 409
    assert run.body["errors"][0]["code"] == "bad-header"
    assert run.body["errors"][0]["source"] == {"header": "X-Command-Client-Id"}


def test_the_entity_id_comes_from_the_context_and_a_rejection_is_a_result(client: TestClient) -> None:
    open_account(client)
    arguments = {"creditId": "r1", "points": 10}
    first = run_command(client, "points.credit", arguments, {"points_account": "a1"})
    assert first.result["status"] == "accepted"

    second = run_command(client, "points.credit", arguments, {"points_account": "a1"})
    assert second.status == 201
    assert second.result["status"] == "rejected"
    assert second.result["reason"] == "duplicate_reference"
    assert [event["type"] for event in second.result["events"]] == ["points.credit_rejected"]


def test_scribe_checks_the_arguments_the_needs_and_the_policy(client: TestClient) -> None:
    assert run_command(client, "points.credit", {"creditId": "r1"}, {"points_account": "a1"}).status == 422
    assert run_command(client, "points.credit", {"creditId": "r1", "points": 5}).status == 422
    assert run_command(client, "points.open", {"accountId": "a1", "owner": "x"}, user=None).status == 403
    assert ledger.store.read_category("points:command") == []


def test_an_async_command_is_pending_until_the_host_handles_it(client: TestClient) -> None:
    open_account(client)
    run_command(client, "points.credit", {"creditId": "r1", "points": 10}, {"points_account": "a1"})
    client_id = str(uuid.uuid4())
    run = run_command(client, "points.debit", {"debitId": "d1", "points": 4}, {"points_account": "a1"}, client_id=client_id)
    assert run.result["status"] == "pending"
    assert get(client, f"/ledger/commands/{client_id}", "alice")[1]["status"] == "pending"

    assert ledger.host().run_once()["handled"] == 1

    status, body = get(client, f"/ledger/commands/{client_id}", "alice")
    assert status == 200
    assert body["status"] == "accepted"
    assert [event["type"] for event in body["events"]] == ["points.debited"]
    assert [payload["status"] for payload in PUBLISHER.on(f"ledger.command.{client_id}")] == ["accepted"]


def test_the_result_of_a_command_is_only_for_its_user(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)
    assert get(client, f"/ledger/commands/{client_id}", "bob")[0] == 404
    assert get(client, f"/ledger/commands/{uuid.uuid4()}", "alice")[0] == 404


def test_a_presenter_has_a_policy(client: TestClient) -> None:
    open_account(client)
    status, body = get(client, "/ledger/presenters/points_account/a1", "alice")
    assert status == 200
    assert body["data"] == {"balance": 0, "status": "open"}
    assert body["streamName"] == "points-a1"
    assert body["version"] == "1"

    assert get(client, "/ledger/presenters/points_account/a1", "bob")[0] == 403
    assert get(client, "/ledger/presenters/nothing/a1", "alice")[0] == 404


def test_a_presenter_gives_times_and_dates_as_text() -> None:
    def present(_account: Any, _at: datetime) -> dict[str, Any]:
        return {"at": datetime(2026, 1, 2, 3, 4, 5, 678000, tzinfo=UTC), "day": date(2026, 1, 2), "days": [date(2026, 1, 3)]}

    presenter = Presenter("times", category="points", present=present, allowed=lambda _user, _id: True)
    other = Ledger(session_factory=SESSIONS, handlers=[points.PointsHandler], presenters=[presenter], get_user=current_user)
    times_app = FastAPI()
    other.mount(times_app)
    with TestClient(times_app) as times_client:
        status, body = get(times_client, "/ledger/presenters/times/a1", "alice")
    assert status == 200
    assert body["data"] == {"at": "2026-01-02T03:04:05.678Z", "day": "2026-01-02", "days": ["2026-01-03"]}


def test_the_time_column_has_microseconds_on_mysql_and_mariadb() -> None:
    for url in ("mysql+mysqldb://host/name", "mariadb+mysqldb://host/name"):
        ddl = str(CreateTable(ledger_tables().messages).compile(create_engine(url)))
        assert "time DATETIME(6) NOT NULL" in ddl, url


def test_the_topic_policy_for_dovetail(client: TestClient) -> None:
    client_id = str(uuid.uuid4())
    run_command(client, "points.open", {"accountId": "a1", "owner": "alice"}, client_id=client_id)

    assert ledger.authorize_topic("alice", f"ledger.command.{client_id}") is True
    assert ledger.authorize_topic("bob", f"ledger.command.{client_id}") is False
    assert ledger.authorize_topic("alice", "ledger.entity.points-a1") is True
    assert ledger.authorize_topic("bob", "ledger.entity.points-a1") is False
    assert ledger.authorize_topic("alice", "ledger.entity.points-a1", "write") is False
    assert ledger.authorize_topic("alice", "note:1") is None


@pytest.mark.parametrize("user", [None, "", "None", SimpleNamespace(id=None), SimpleNamespace(id="")])
def test_the_policy_compares_the_user_of_a_command(user: Any) -> None:
    result = ledger.runtime.send_command("points.open", data={"accountId": "a1", "owner": "alice"})
    assert ledger.command_allowed(user, result.command_id) is False
    assert ledger.authorize_topic(user, f"ledger.command.{result.command_id}") is False


def test_a_rolled_back_session_leaves_no_state_and_no_topics() -> None:
    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    with SESSIONS() as session, store.bind(session):
        ledger.runtime.send_command("points.open", data={"accountId": "a3", "owner": "alice"})
        ledger.runtime.send_command("points.credit", data={"accountId": "a3", "creditId": "r1", "points": 50})
        session.rollback()
    assert PUBLISHER.publications == []

    result = ledger.runtime.send_command("points.open", data={"accountId": "a3", "owner": "bob"})
    assert result.status == "accepted"
    entity, version, _info = ledger.runtime.store_for("points").fetch("a3")
    assert (entity.owner, entity.balance, version) == ("bob", 0, 1)


def test_topics_are_published_after_the_commit() -> None:
    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    with SESSIONS() as session, store.bind(session):
        ledger.runtime.send_command("points.open", data={"accountId": "a2", "owner": "alice"})
        assert PUBLISHER.publications == []
        session.commit()
    topics = ["ledger.command." if topic.startswith("ledger.command.") else topic for topic, _payload in PUBLISHER.publications]
    assert topics == ["ledger.command.", "ledger.entity.points-a2"]


def test_the_rollback_of_a_savepoint_of_the_app_drops_its_topics() -> None:
    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    with SESSIONS() as session, store.bind(session):
        ledger.runtime.send_command("points.open", data={"accountId": "b1", "owner": "alice"})
        savepoint = session.begin_nested()
        with session.begin_nested():
            ledger.runtime.send_command("points.open", data={"accountId": "b2", "owner": "alice"})
        ledger.runtime.send_command("points.open", data={"accountId": "b3", "owner": "alice"})
        savepoint.rollback()
        with session.begin_nested():
            ledger.runtime.send_command("points.open", data={"accountId": "b4", "owner": "alice"})
        session.commit()
    entities = [topic for topic, _payload in PUBLISHER.publications if topic.startswith("ledger.entity.")]
    assert entities == ["ledger.entity.points-b1", "ledger.entity.points-b4"]
    assert ledger.store.read_stream("points-b2") == ledger.store.read_stream("points-b3") == []


def test_a_publisher_that_fails_after_the_commit_does_not_fail_the_commit(caplog: pytest.LogCaptureFixture) -> None:
    published: list[str] = []

    class Failing:
        def publish(self, topic: str, payload: dict[str, Any]) -> None:
            published.append(topic)
            raise RuntimeError("the publisher is down")

    other = Ledger(session_factory=SESSIONS, handlers=[points.PointsHandler], get_user=current_user, publisher=Failing())
    store = other.store
    assert isinstance(store, SqlAlchemyStore)
    with SESSIONS() as session, store.bind(session):
        other.runtime.send_command("points.open", data={"accountId": "a10", "owner": "alice"})
        session.commit()
    assert [topic.split(".")[1] for topic in published] == ["command", "entity"]
    assert "publish failed: the publisher is down" in caplog.text
    assert store.stream_version("points-a10") == 1


def test_the_scribe_catalog_has_the_ledger_commands(client: TestClient) -> None:
    status, body = get(client, "/scribe/commands", "alice")
    assert status == 200
    commands = {command["id"]: command["attributes"] for command in body["data"]}

    assert sorted(commands) == ["points.credit", "points.debit", "points.open"]
    assert commands["points.credit"]["title"] == "Credit points"
    assert commands["points.credit"]["needs"] == ["points_account"]
    assert "accountId" not in commands["points.credit"]["arguments"]["properties"]
    assert sorted(commands["points.credit"]["arguments"]["required"]) == ["creditId", "points"]


def test_the_command_line_writes_the_contract(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = tmp_path / "ledger-contract.json"
    assert main(["contract", "test_fastapi:ledger", "--output", str(path)]) == 0
    assert "ledger: wrote" in capsys.readouterr().out
    contract = json.loads(path.read_text("utf-8"))
    schema = json.loads((root() / "contract.schema.json").read_text("utf-8"))
    jsonschema.Draft202012Validator(schema).validate(contract)
    assert contract["server"].startswith("ledger-fastapi ")
    commands = {command["type"]: command for command in contract["commands"]}
    assert commands["points.credit"]["entityFrom"] == "points_account"
    assert commands["points.debit"]["mode"] == "async"


def test_the_command_line_reads_each_category_once(client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    open_account(client)
    run_command(client, "points.credit", {"creditId": "r1", "points": 10}, {"points_account": "a1"})
    run_command(client, "points.debit", {"debitId": "d1", "points": 4}, {"points_account": "a1"})
    assert main(["consume", "test_fastapi:ledger", "--once", "--name", "cli"]) == 0
    assert "handled: 1" in capsys.readouterr().out
    entity, _version, _info = ledger.runtime.store_for("points").fetch("a1")
    assert entity.balance == 6


def test_a_savepoint_rollback_keeps_the_topics_of_the_session() -> None:
    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    client_id = str(uuid.uuid4())
    with SESSIONS() as session, store.bind(session):
        ledger.runtime.send_command("points.open", data={"accountId": "a4", "owner": "alice"}, id=client_id)
        # The same message ID again: the write of the store rolls back its savepoint.
        replay = ledger.runtime.send_command("points.open", data={"accountId": "a4", "owner": "alice"}, id=client_id)
        assert replay.replayed is True
        session.commit()
    assert [topic for topic, _payload in PUBLISHER.publications] == [f"ledger.command.{client_id}", "ledger.entity.points-a4"]


def balance_row(account_id: str) -> tuple[int, int] | None:
    with SESSIONS() as session:
        row = session.scalars(select(PointsBalance).where(PointsBalance.account_id == account_id)).one_or_none()
        return (row.balance, row.version) if row else None


def test_an_inline_view_writes_in_the_transaction_of_the_events(client: TestClient) -> None:
    open_account(client, "a5")
    run_command(client, "points.credit", {"creditId": "r5", "points": 30}, {"points_account": "a5"})
    assert balance_row("a5") == (30, 2)

    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    with SESSIONS() as session, store.bind(session):
        ledger.runtime.send_command("points.open", data={"accountId": "a6", "owner": "alice"})
        assert session.scalars(select(PointsBalance).where(PointsBalance.account_id == "a6")).one_or_none() is not None
        session.rollback()
    assert balance_row("a6") is None


def test_the_command_line_rebuilds_a_view(client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    open_account(client, "a7")
    run_command(client, "points.credit", {"creditId": "r7", "points": 12}, {"points_account": "a7"})
    with SESSIONS() as session:
        session.execute(update(PointsBalance).values(balance=999))
        session.commit()
    assert main(["rebuild", "test_fastapi:ledger", "points_balances"]) == 0
    assert "2 events applied to points_balances" in capsys.readouterr().out
    assert balance_row("a7") == (12, 2)


def test_the_command_line_reads_the_streams(client: TestClient, capsys: pytest.CaptureFixture[str]) -> None:
    open_account(client, "a8")
    run_command(client, "points.credit", {"creditId": "r8", "points": 5}, {"points_account": "a8"})
    capsys.readouterr()

    assert main(["streams", "test_fastapi:ledger", "points"]) == 0
    assert re.search(r"points-a8\s+3\s+ledger.handled", capsys.readouterr().out)
    assert main(["read", "test_fastapi:ledger", "points-a8", "--position", "2"]) == 0
    assert [json.loads(line)["type"] for line in capsys.readouterr().out.splitlines()] == ["points.credited", "ledger.handled"]
    assert main(["replay", "test_fastapi:ledger", "points-a8"]) == 0
    assert json.loads(capsys.readouterr().out.splitlines()[-1])["entity"]["balance"] == 5
    assert main(["snapshots-drop", "test_fastapi:ledger", "points"]) == 0
    assert capsys.readouterr().out == "ledger: dropped the snapshots of 0 entities\n"
    with pytest.raises(ConfigurationError):  # an inline view has no consumer
        main(["rewind", "test_fastapi:ledger", "points_balances"])


def test_the_command_line_rewinds_each_member_or_one_member(capsys: pytest.CaptureFixture[str]) -> None:
    def members() -> list[Consumer]:
        return [Consumer(ledger.store, "points:command", name="host", group_member=number, group_size=2) for number in (0, 1)]

    def positions() -> list[int]:
        return [member.position() for member in members()]

    for member in members():
        member.seek(7)
    assert positions() == [8, 8]
    rewind = ["rewind", "test_fastapi:ledger", "host"]
    assert main(rewind) == 0
    assert positions() == [1, 1]
    for member in members():
        member.seek(7)
    assert main([*rewind, "--group-member", "1", "--group-size", "2"]) == 0
    assert positions() == [8, 1]
    assert capsys.readouterr().out.splitlines() == [
        "ledger: the consumers named host start again from the first message",
        "ledger: the consumers named host start again from the first message (only member 1 of 2)",
    ]
    for options in (["--group-member", "1"], ["--group-size", "2"]):
        for command in (rewind, ["consume", "test_fastapi:ledger", "--once"]):
            with pytest.raises(SystemExit, match="Give --group-member and --group-size together"):
                main([*command, *options])


@pytest.fixture
def script(tmp_path: Path) -> list[str]:
    """The console script. The folder tmp_path has the app folder_app:ledger, with a memory store."""
    (tmp_path / "folder_app.py").write_text(
        "from ledger_core import MemoryStore\n"
        "from ledger_core.conformance import points\n"
        "from ledger_fastapi import Ledger\n"
        "ledger = Ledger(session_factory=None, store=MemoryStore(), handlers=[points.PointsHandler], get_user=lambda: None)\n",
        "utf-8",
    )
    return [str(Path(sys.executable).with_name("ledger-fastapi"))]


def test_the_console_script_finds_an_app_in_the_current_folder(tmp_path: Path, script: list[str]) -> None:
    done = subprocess.run([*script, "streams", "folder_app:ledger", "points"], cwd=tmp_path, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    assert done.stdout.startswith("stream")


def test_the_host_of_the_command_line_stops_on_sigterm(tmp_path: Path, script: list[str]) -> None:
    code = "import sys, ledger_fastapi.cli as cli; from ledger_core import Host; run = Host.run_once\n"
    code += "def run_once(host):\n    print('ran', flush=True)\n    return run(host)\n"
    code += "Host.run_once = run_once\nsys.exit(cli.main(['consume', 'folder_app:ledger', '--interval', '0.01']))"
    with subprocess.Popen([sys.executable, "-c", code], cwd=tmp_path, stdout=subprocess.PIPE, text=True) as host:
        assert host.stdout is not None
        assert host.stdout.readline() == "ran\n"
        host.terminate()
        host.communicate(timeout=20)
    assert host.returncode == 0


def test_the_command_line_refuses_a_target_that_is_not_a_ledger() -> None:
    with pytest.raises(SystemExit, match="Give the Ledger object as module:attribute, not test_fastapi"):
        main(["streams", "test_fastapi", "points"])
    with pytest.raises(SystemExit, match="test_fastapi:app is not a Ledger object"):
        main(["streams", "test_fastapi:app", "points"])


def test_a_write_that_breaks_a_unique_index_gives_a_ledger_error(monkeypatch: pytest.MonkeyPatch) -> None:
    store = ledger.store
    assert isinstance(store, SqlAlchemyStore)
    real_hash = streams.group_hash
    first = MessageData(type="First")

    def race(stream: str, message: MessageData) -> None:
        """Writes `first` after the checks of the write of `message`, before its insert."""

        def group_hash(value: str | None) -> int:
            monkeypatch.setattr(streams, "group_hash", real_hash)
            store.write([first], "race-1")
            return real_hash(value)

        monkeypatch.setattr(streams, "group_hash", group_hash)
        with SESSIONS() as session, store.bind(session):
            store.write([message], stream)

    with pytest.raises(ExpectedVersionError, match="A write to race-1 had a version conflict"):
        race("race-1", MessageData(type="Second"))
    with pytest.raises(DuplicateMessageIdError, match="UNIQUE constraint failed: ledger_messages.message_id"):
        race("other-1", MessageData(type="Second", id=first.id))


def test_a_write_of_no_messages_gives_the_version() -> None:
    assert ledger.store.write([], "empty-1") == -1
    ledger.store.write([MessageData(type="One"), MessageData(type="Two")], "empty-1")
    assert ledger.store.write([], "empty-1", expected_version=1) == 1


def test_the_command_line_runs_the_store_suite(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["conformance", "test_fastapi:ledger"]) == 1
    assert "--yes" in capsys.readouterr().out
    assert main(["conformance", "test_fastapi:ledger", "--yes"]) == 0
    assert re.search(r"^ledger: \d+ passed, 0 failed", capsys.readouterr().out, re.M)


def test_the_inspect_routes_are_for_the_allowed_users(client: TestClient) -> None:
    open_account(client, "a9")
    run_command(client, "points.credit", {"creditId": "r9", "points": 4}, {"points_account": "a9"})

    assert get(client, "/ledger/inspect/streams/points-a9", "alice")[0] == 403
    status, body = get(client, "/ledger/inspect/streams/points-a9?position=2", "admin")
    assert status == 200
    assert [message["type"] for message in body["messages"]] == ["points.credited", "ledger.handled"]
    assert body["messages"][0]["position"] == "2"
    assert [row["entity"]["balance"] for row in body["entities"]] == [0, 0, 4, 4]

    _status, body = get(client, "/ledger/inspect/streams/points:command-a9", "admin")
    assert [message["type"] for message in body["messages"]] == ["points.open", "points.credit"]
    assert body["entities"] is None

    _status, body = get(client, "/ledger/inspect/categories/points", "admin")
    assert [(row["streamName"], row["version"]) for row in body["streams"]] == [("points-a9", "3")]
    assert get(client, "/ledger/inspect/streams/points-a9?limit=x", "admin")[0] == 400
