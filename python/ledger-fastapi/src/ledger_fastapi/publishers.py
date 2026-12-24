"""Publishers for SQLAlchemy sessions."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import event
from sqlalchemy.orm import Session, SessionTransaction

from ledger_core import Publisher

PENDING = "ledger_publications"

log = logging.getLogger("ledger")


class AfterCommitPublisher:
    """Publishes after the root transaction of the session commits. A client that gets a topic
    message can then read the result. A rollback drops the messages. A savepoint does not
    publish. With no bound session, the write has committed, and it publishes at once.

    The write has committed when a deferred publication runs, so a failure of the publisher must
    not fail the commit: the publisher logs it, as the runtime does."""

    def __init__(self, store: Any, publisher: Publisher) -> None:
        self.store = store
        self.publisher = publisher

    def publish(self, topic: str, payload: dict[str, Any]) -> None:
        session: Session | None = getattr(self.store, "bound_session", None)
        if session is None:
            self.publisher.publish(topic, payload)
            return
        if PENDING not in session.info:
            session.info[PENDING] = []
            event.listen(session, "after_commit", self._after_commit)
            event.listen(session, "after_transaction_end", self._after_transaction_end)
        session.info[PENDING].append((topic, payload))

    def _after_commit(self, session: Session) -> None:
        # SQLAlchemy also calls after_commit when a savepoint is released. Only the commit of the
        # root transaction publishes.
        if session.in_nested_transaction():
            return
        pending = session.info.get(PENDING) or []
        session.info[PENDING] = []
        for topic, payload in pending:
            try:
                self.publisher.publish(topic, payload)
            except Exception as error:  # noqa: BLE001 - the transaction has committed
                log.warning("[ledger] publish failed: %s", error)

    @staticmethod
    def _after_transaction_end(session: Session, transaction: SessionTransaction) -> None:
        # The root transaction ended with no commit: drop its messages.
        if transaction.parent is None:
            session.info[PENDING] = []
