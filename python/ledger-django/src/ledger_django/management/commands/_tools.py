"""The Tools of ledger-py-core, for the Django commands."""

from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand, CommandError

import ledger_django
from ledger_core import ConfigurationError, Host
from ledger_core.tools import Tools


def tools(command: BaseCommand) -> Tools:
    return Tools(ledger_django.runtime(), out=command.stdout)  # type: ignore[arg-type]


def group_host(command_options: dict[str, Any], **options: Any) -> Host:
    """The host with `--group-member` and `--group-size`: one member of a group, or no group."""
    member, size = command_options["group_member"], command_options["group_size"]
    if (member is None) != (size is None):
        raise CommandError("Give --group-member and --group-size together")
    try:
        return Host(ledger_django.runtime(), group_member=member, group_size=size, **options)
    except ConfigurationError as error:
        raise CommandError(str(error)) from error


def finish(status: int) -> None:
    if status != 0:
        raise CommandError("ledger: a step failed")
