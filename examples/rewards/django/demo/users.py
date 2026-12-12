"""The users of the demo, and the policies of the routes."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from django.http import HttpRequest, HttpResponse

from rewards import DemoUser, is_admin, member_of

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, accept, x-command-client-id, x-demo-user",
    "Access-Control-Expose-Headers": "location",
}


def demo_user(request: HttpRequest) -> DemoUser | None:
    """The user of a request, from the X-Demo-User header: "admin", or the ID of a member."""
    value = (request.headers.get("X-Demo-User") or "").strip()
    if not value:
        return None
    return DemoUser(id=value, admin=value == "admin")


def actor(user: Any) -> str:
    return "" if user is None else str(user.id)


def account_allowed(user: Any, account_id: str) -> bool:
    return is_admin(user) or (user is not None and member_of(account_id) == user.id)


def inspect_allowed(user: Any) -> bool:
    return is_admin(user)


class DemoMiddleware:
    """Sets `request.user` from X-Demo-User, answers the CORS preflight, and adds the CORS
    headers: the demo app of the site runs on another origin."""

    def __init__(self, get_response: Callable[[HttpRequest], HttpResponse]) -> None:
        self.get_response = get_response

    def __call__(self, request: HttpRequest) -> HttpResponse:
        if request.method == "OPTIONS":
            response = HttpResponse(status=204)
        else:
            request.user = demo_user(request)  # type: ignore[assignment]
            response = self.get_response(request)
        for key, value in CORS.items():
            response[key] = value
        return response
