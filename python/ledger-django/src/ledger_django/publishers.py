"""Publishers for Django."""

from __future__ import annotations

from functools import partial
from typing import Any

from django.db import transaction

from ledger_core import Publisher


class AfterCommitPublisher:
    """Publishes after the transaction of the write commits. A client that gets a topic message
    can then read the result. Outside a transaction, it publishes at once."""

    def __init__(self, publisher: Publisher, using: str = "default") -> None:
        self.publisher = publisher
        self.using = using

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        transaction.on_commit(partial(self.publisher.publish, topic, payload), using=self.using)
