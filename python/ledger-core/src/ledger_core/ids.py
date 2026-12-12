"""Deterministic message IDs.

A process and a clock give each command a name-based UUID (version 5), so a second run of the
same step sends the same ID, and the runtime replays it (idempotence check 1). The IDs are the
same in each language.
"""

from __future__ import annotations

import uuid

NAMESPACE = uuid.UUID("5d34d73d-8361-5ddc-a555-1b104520fee1")


def uuid5(name: str) -> str:
    """The version 5 UUID of a name in the Ledger namespace."""
    return str(uuid.uuid5(NAMESPACE, name))
