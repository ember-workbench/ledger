"""Publishers for Django."""

from __future__ import annotations

import logging
from functools import partial
from typing import Any

from django.db import transaction

from ledger_core import Publisher

log = logging.getLogger("ledger")


class AfterCommitPublisher:
    """Publishes after the transaction of the write commits. A client that gets a topic message
    can then read the result. Outside a transaction, it publishes at once.

    The write has committed when a publication runs, so a failure of the publisher must not fail
    the request: this class logs it."""

    def __init__(self, publisher: Publisher, using: str = "default") -> None:
        self.publisher = publisher
        self.using = using

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        transaction.on_commit(partial(self._publish, topic, payload), using=self.using)

    def _publish(self, topic: str, payload: dict[str, Any]) -> None:
        try:
            self.publisher.publish(topic, payload)
        except Exception as error:  # noqa: BLE001 - the transaction has committed
            log.warning("[ledger] publish failed: %s", error)
