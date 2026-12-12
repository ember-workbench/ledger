from __future__ import annotations

from collections.abc import Callable
from typing import Any

from django.http import HttpRequest, HttpResponse

from ledger_core import MemoryPublisher

PUBLISHER = MemoryPublisher()


def actor(user: Any) -> str:
    return "" if user is None else str(user)


class UserHeaderMiddleware:
    """The user of a test request is the X-User header: a string, or None."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        request.user = request.headers.get("X-User") or None  # type: ignore[assignment]
        return self.get_response(request)


def inspect_allowed(user: Any) -> bool:
    return user == "admin"
