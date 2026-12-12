"""The Ledger routes. The answers are JSON."""

from __future__ import annotations

from django.http import HttpRequest, JsonResponse
from django.views.decorators.http import require_GET

import ledger_django
from ledger_core import Inspector
from ledger_core import stream_name as streams

from .conf import ledger_settings


def _error(status: int, code: str, title: str) -> JsonResponse:
    return JsonResponse({"errors": [{"status": str(status), "code": code, "title": title}]}, status=status)


@require_GET
def command(request: HttpRequest, id: str) -> JsonResponse:
    """The result of a command: pending, accepted or rejected, with the events. Only the user who
    sent the command can read it. Another command ID gives 404, so the answer does not tell
    which IDs exist."""
    user = ledger_settings().current_user(request)
    if not ledger_django.command_allowed(user, id):
        return _error(404, "not-found", "Not found")
    return JsonResponse(ledger_django.response(ledger_django.runtime().result(id)))


@require_GET
def presenter(request: HttpRequest, name: str, id: str) -> JsonResponse:
    """A presenter of one entity, with the version of the entity stream."""
    runtime = ledger_django.runtime()
    found = runtime.presenters.get(name)
    if found is None:
        return _error(404, "not-found", "Not found")
    if not found.allowed(ledger_settings().current_user(request), id):
        return _error(403, "forbidden", "Not allowed")
    entity, version, _info = runtime.store_for(found.category).fetch(id)
    return JsonResponse(
        {
            "name": found.name,
            "id": id,
            "streamName": streams.build(found.category, id),
            "version": None if version is None else str(version),
            "data": found(entity, runtime.clock()),
        }
    )


def _inspect_forbidden(request: HttpRequest) -> JsonResponse | None:
    options = ledger_settings()
    if options.inspect_allowed(options.current_user(request)):
        return None
    return _error(403, "forbidden", "Not allowed")


@require_GET
def inspect_category(request: HttpRequest, category: str) -> JsonResponse:
    """The streams of a category, for <LedgerInspector>. The INSPECT_ALLOWED policy decides."""
    return _inspect_forbidden(request) or JsonResponse(Inspector(ledger_django.runtime()).category_document(category))


@require_GET
def inspect_stream(request: HttpRequest, name: str) -> JsonResponse:
    """The messages of a stream, with the entity after each message. The INSPECT_ALLOWED policy
    decides."""
    forbidden = _inspect_forbidden(request)
    if forbidden:
        return forbidden
    if "-" not in name:
        return _error(404, "not-found", "Not found")
    try:
        position = int(request.GET["position"]) if request.GET.get("position") else None
        limit = min(max(int(request.GET.get("limit") or 100), 1), 1000)
    except ValueError:
        return _error(400, "bad-request", "Not a number")
    return JsonResponse(Inspector(ledger_django.runtime()).stream_document(name, position=position, limit=limit))
