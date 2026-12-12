"""The Ledger routes. The answers are JSON."""

from __future__ import annotations

from django.http import HttpRequest, JsonResponse
from django.views.decorators.http import require_GET

import ledger_django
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
