"""The HTTP routes of the demo server. The Rails and Node demos have the same tests."""

from __future__ import annotations

import json
import os
import tempfile
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "demo.settings")
os.environ.setdefault("DEMO_DATABASE", str(Path(tempfile.mkdtemp(prefix="rewards-demo-")) / "demo.sqlite3"))

import django  # noqa: E402

django.setup()

import ledger_django  # noqa: E402
import pytest  # noqa: E402
from django.core.management import call_command  # noqa: E402
from django.test import Client  # noqa: E402
from ledger_django.store import DjangoStore  # noqa: E402
from scribe_django.models import CommandChange, CommandLog, CommandRun  # noqa: E402

from demo import clock, host  # noqa: E402
from rewards import VIEWS  # noqa: E402

START = "2026-03-01T10:00:00.000Z"
ACCOUNT = "m1+gold"

call_command("migrate", verbosity=0)


@pytest.fixture(autouse=True)
def clean() -> None:
    DjangoStore().clear()
    for model in (CommandChange, CommandLog, CommandRun):
        model.objects.all().delete()
    ledger_django.reset()
    host.reset()
    clock.reset(lambda: datetime.fromisoformat(START))
    for view in VIEWS:
        view.clear()


@pytest.fixture
def client() -> Client:
    return Client()


def run(
    client: Client, user: str | None, command: str, args: dict[str, Any] | None = None, context: dict[str, Any] | None = None
) -> tuple[int, dict[str, Any] | None, str]:
    client_id = str(uuid.uuid4())
    headers = {"X-Command-Client-Id": client_id}
    if user:
        headers["X-Demo-User"] = user
    context = {"points_account": ACCOUNT} if context is None else context
    attributes = {"command": command, "arguments": args or {}, "context": context}
    response = client.post(
        "/scribe/command-runs",
        data=json.dumps({"data": {"type": "command-runs", "attributes": attributes}}),
        content_type="application/vnd.api+json",
        headers=headers,
    )
    body = response.json()
    return response.status_code, (body.get("data") or {}).get("attributes", {}).get("result"), client_id


def get(client: Client, user: str | None, path: str) -> tuple[int, Any]:
    response = client.get(path, headers={"X-Demo-User": user} if user else {})
    return response.status_code, response.json()


def post(client: Client, user: str, path: str, body: dict[str, Any]) -> tuple[int, Any]:
    response = client.post(path, data=json.dumps(body), content_type="application/json", headers={"X-Demo-User": user})
    return response.status_code, response.json()


def open_and_earn(client: Client, points: int = 100, expiry_time: str = "2026-04-01T00:00:00Z") -> None:
    run(client, "m1", "points.open_account")
    run(client, "m1", "points.earn", {"reference": "o1", "points": points, "source": "purchase", "expiryTime": expiry_time})
    host.settle()


def test_a_direct_command_answers_201_with_the_result(client: Client) -> None:
    status, result, client_id = run(client, "m1", "points.open_account")
    assert status == 201
    assert result is not None
    assert result["status"] == "accepted"
    assert result["topic"] == f"ledger.command.{client_id}"
    assert result["location"] == f"/ledger/commands/{client_id}"
    assert [event["type"] for event in result["events"]] == ["AccountOpened"]


def test_an_async_command_is_pending_and_the_host_finishes_it(client: Client) -> None:
    run(client, "m1", "points.open_account")
    args = {"reference": "o1", "points": 100, "source": "purchase", "expiryTime": "2026-04-01T00:00:00Z"}
    status, result, client_id = run(client, "m1", "points.earn", args)
    assert status == 201
    assert result is not None and result["status"] == "pending"
    assert get(client, "m1", f"/ledger/commands/{client_id}")[1]["status"] == "pending"

    host.settle()
    done = get(client, "m1", f"/ledger/commands/{client_id}")[1]
    assert done["status"] == "accepted"
    assert [event["type"] for event in done["events"]] == ["PointsEarned"]


def test_the_presenter_and_the_views_are_for_the_member_and_the_admin(client: Client) -> None:
    open_and_earn(client)
    status, wallet = get(client, "m1", f"/ledger/presenters/points_account/{ACCOUNT}")
    assert status == 200
    assert {key: wallet["data"][key] for key in ("status", "balance", "available", "pending")} == {
        "status": "open",
        "balance": 100,
        "available": 100,
        "pending": 0,
    }
    assert get(client, "m2", f"/ledger/presenters/points_account/{ACCOUNT}")[0] == 403

    balances = get(client, "m1", f"/rewards/views/rewards_balances/{ACCOUNT}")[1]["data"]
    assert [balances["exists"], balances["status"], balances["balance"]] == [True, "open", 100]
    rows = get(client, "m1", f"/rewards/views/rewards_statement/{ACCOUNT}")[1]["data"]["rows"]
    assert [[row[key] for key in ("kind", "points", "reference", "balance", "time")] for row in rows] == [
        ["earned", 100, "o1", 100, START]
    ]
    assert get(client, "m2", f"/rewards/views/rewards_statement/{ACCOUNT}")[0] == 403
    assert get(client, "m1", "/rewards/views/rewards_liability/gold")[0] == 403
    assert get(client, "admin", "/rewards/views/rewards_liability/gold")[1]["data"]["months"] == [
        {"month": "2026-03", "earned": 100, "redeemed": 0, "expired": 0, "outstanding": 100}
    ]
    assert get(client, "admin", "/rewards/views/nothing/x")[0] == 404
    accounts = get(client, "admin", "/rewards/accounts")[1]["data"]
    assert [[row["accountId"], row["balance"]] for row in accounts] == [[ACCOUNT, 100]]
    assert get(client, "m1", "/rewards/accounts")[0] == 403


def test_the_policies_refuse_another_member_an_admin_command_and_an_internal_command(client: Client) -> None:
    open_and_earn(client)
    adjust = {"adjustmentId": "j1", "points": 5, "reasonCode": "goodwill", "expiryTime": "2026-05-01T00:00:00Z"}
    assert run(client, "m2", "points.redeem", {"redemptionId": "r1", "points": 10})[0] == 403
    assert run(client, None, "points.redeem", {"redemptionId": "r1", "points": 10})[0] == 403
    assert run(client, "m1", "points.adjust", adjust)[0] == 403
    assert run(client, "admin", "points.expire")[0] == 403
    assert (run(client, "admin", "points.adjust", adjust)[1] or {})["status"] == "accepted"
    assert (run(client, "m1", "points.redeem", {"redemptionId": "r1", "points": 10})[1] or {})["status"] == "accepted"


def test_the_time_of_the_demo_moves_and_the_expiry_clock_expires_the_points(client: Client) -> None:
    open_and_earn(client, 100, "2026-03-10T00:00:00Z")
    assert post(client, "m1", "/rewards/clock", {"days": 10})[0] == 403
    assert post(client, "admin", "/rewards/clock", {"days": -1})[0] == 400
    status, moved = post(client, "admin", "/rewards/clock", {"days": 10})
    assert status == 200
    assert moved["data"] == {"now": "2026-03-11T10:00:00.000Z", "sent": 1}
    assert get(client, "m1", "/rewards/clock")[1]["data"]["now"] == "2026-03-11T10:00:00.000Z"
    assert get(client, "m1", f"/rewards/views/rewards_balances/{ACCOUNT}")[1]["data"]["balance"] == 0
    rows = get(client, "m1", f"/rewards/views/rewards_statement/{ACCOUNT}")[1]["data"]["rows"]
    assert [[row["kind"], row["points"], row["time"]] for row in rows] == [
        ["earned", 100, START],
        ["expired", -100, "2026-03-11T10:00:00.000Z"],
    ]


def test_the_cors_preflight_and_headers(client: Client) -> None:
    preflight = client.options("/scribe/command-runs")
    assert preflight.status_code == 204
    assert "x-demo-user" in preflight["Access-Control-Allow-Headers"]
    assert client.get("/rewards/clock")["Access-Control-Allow-Origin"] == "*"


def test_the_scribe_catalog_lists_the_commands_of_the_user(client: Client) -> None:
    commands = get(client, "m1", "/scribe/commands")[1]["data"]
    ids = [command["id"] for command in commands]
    assert "points.redeem" in ids
    assert "points.adjust" not in ids
    assert "points.expire" not in ids
    redeem = next(command for command in commands if command["id"] == "points.redeem")["attributes"]
    assert redeem["needs"] == ["points_account"]
    assert sorted(redeem["arguments"]["properties"]) == ["points", "redemptionId"]
    admin = [command["id"] for command in get(client, "admin", "/scribe/commands")[1]["data"]]
    assert "points.adjust" in admin
    assert "points.send_transfer" not in admin


def test_a_run_needs_the_account_in_the_context(client: Client) -> None:
    assert run(client, "m1", "points.redeem", {"redemptionId": "r1", "points": 10}, {})[0] == 422
