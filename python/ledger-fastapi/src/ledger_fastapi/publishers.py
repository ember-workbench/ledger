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
    message can then read the result. A rollback drops the messages, and the rollback
    of a savepoint drops the messages of that savepoint. The release of a savepoint does not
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
            event.listen(session, "after_soft_rollback", self._after_soft_rollback)
            event.listen(session, "after_transaction_end", self._after_transaction_end)
        session.info[PENDING].append((session.get_nested_transaction(), topic, payload))

    def _after_commit(self, session: Session) -> None:
        # SQLAlchemy also calls after_commit when a savepoint is released. Only the commit of the
        # root transaction publishes.
        if session.in_nested_transaction():
            return
        pending = session.info.get(PENDING) or []
        session.info[PENDING] = []
        for _savepoint, topic, payload in pending:
            try:
                self.publisher.publish(topic, payload)
            except Exception as error:  # noqa: BLE001 - the transaction has committed
                log.warning("[ledger] publish failed: %s", error)

    @staticmethod
    def _after_soft_rollback(session: Session, rolled_back: SessionTransaction) -> None:
        # A savepoint that rolled back: drop the messages sent in it, and in the savepoints in it.
        pending = session.info.get(PENDING) or []
        session.info[PENDING] = [entry for entry in pending if not _is_in(entry[0], rolled_back)]

    @staticmethod
    def _after_transaction_end(session: Session, transaction: SessionTransaction) -> None:
        # The root transaction ended with no commit: drop its messages.
        if transaction.parent is None:
            session.info[PENDING] = []


def _is_in(transaction: SessionTransaction | None, outer: SessionTransaction) -> bool:
    """True when `transaction` is `outer`, or a savepoint in it."""
    while transaction is not None:
        if transaction is outer:
            return True
        transaction = transaction.parent
    return False
