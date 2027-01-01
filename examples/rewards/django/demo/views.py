"""The demo routes: the rows of the views, the accounts and the time of the demo."""

from __future__ import annotations

import json
from typing import Any

from django.http import HttpRequest, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET

from rewards import VIEWS, BalancesView, is_admin, member_of, time

from . import clock, host

VIEW_CLASSES = {view.view_name: view for view in VIEWS}


def _problem(status: int, code: str, title: str) -> JsonResponse:
    return JsonResponse({"errors": [{"status": str(status), "code": code, "title": title}]}, status=status)


def _view_allowed(user: Any, name: str, id: str) -> bool:
    if is_admin(user):
        return True
    return user is not None and name != "rewards_liability" and member_of(id) == user.id


@require_GET
def view(request: HttpRequest, name: str, id: str) -> JsonResponse:
    found = VIEW_CLASSES.get(name)
    if found is None:
        return _problem(404, "not-found", "No view has this name")
    if not _view_allowed(request.user, name, id):
        return _problem(403, "forbidden", "Not allowed")
    return JsonResponse({"data": found.read(id)})  # type: ignore[attr-defined]


@require_GET
def accounts(request: HttpRequest) -> JsonResponse:
    if not is_admin(request.user):
        return _problem(403, "forbidden", "Not allowed")
    return JsonResponse({"data": BalancesView.all()})


def _is_day_count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 3650


@csrf_exempt
def demo_clock(request: HttpRequest) -> JsonResponse:
    if request.method == "GET":
        return JsonResponse({"data": {"now": time(clock.now())}})
    if request.method != "POST":
        return _problem(405, "method-not-allowed", "Use GET or POST")
    if not is_admin(request.user):
        return _problem(403, "forbidden", "Not allowed")
    try:
        days = json.loads(request.body or b"{}").get("days")
    except (ValueError, AttributeError):
        return _problem(400, "bad-request", "The body is not a JSON object")
    if not _is_day_count(days):
        return _problem(400, "bad-request", "days is a whole number from 0 to 3650")
    sent = host.advance(days)
    return JsonResponse({"data": {"now": time(clock.now()), "sent": sent}})
