"""The SQL table store, through the Django ORM."""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

from django.conf import settings
from django.db import IntegrityError, connections, transaction
from django.db.models import BooleanField, Max, QuerySet
from django.db.models.expressions import RawSQL

from ledger_core import DuplicateMessageIdError, ExpectedVersionError, MessageData, check_expected_version
from ledger_core import stream_name as streams

from .models import StoredMessage

COLUMNS = ("global_position", "message_id", "stream_name", "position", "type", "data", "metadata", "time")


class DjangoStore:
    """A message store in one SQL table (docs/sql-table.md), through the Django ORM. It runs on
    PostgreSQL, MySQL and SQLite. The migration of the app makes the table::

        store = DjangoStore()                  # the default database
        store = DjangoStore(using="events")    # another database alias

    A write locks the category of its stream until its transaction ends, as Message DB does:

        PostgreSQL  pg_advisory_xact_lock on the hash_64 of the category.
        MySQL       A row lock on the category in the table `ledger_messages_locks`.
        SQLite      One writer at a time. Set "transaction_mode": "IMMEDIATE" in the OPTIONS
                    of the database (Django 5.1 or later).
    """

    def __init__(self, using: str = "default") -> None:
        self.using = using

    def capabilities(self) -> list[str]:
        return ["transaction", "consumer_groups"]

    @property
    def messages(self) -> QuerySet[StoredMessage]:
        return StoredMessage.objects.using(self.using)

    @contextmanager
    def transaction(self) -> Iterator[None]:
        with transaction.atomic(using=self.using):
            yield

    def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
        try:
            with transaction.atomic(using=self.using):
                self._lock(streams.category(stream_name))
                current = self._check(messages, stream_name, expected_version)
                rows = self._rows_to_insert(messages, stream_name, current)
                self.messages.bulk_create(rows)
                return current + len(rows)
        except IntegrityError as error:
            if "message_id" in str(error):
                raise DuplicateMessageIdError(str(error)) from error
            raise ExpectedVersionError(f"A write to {stream_name} had a version conflict") from error

    def _check(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None) -> int:
        """Checks the expected version and the message IDs of a write. Gives the version of the
        stream, or -1 when it has no messages."""
        current = self.stream_version(stream_name)
        check_expected_version(expected_version, current, stream_name)
        ids = [message.id for message in messages]
        if len(set(ids)) != len(ids) or self.messages.filter(message_id__in=ids).exists():
            raise DuplicateMessageIdError("A message ID is already in the message store")
        return -1 if current is None else current

    def _rows_to_insert(self, messages: Sequence[MessageData], stream_name: str, current: int) -> list[StoredMessage]:
        """The table rows of the messages, after the version `current` of the stream."""
        category = streams.category(stream_name)
        time = self._now()
        group_hash = streams.group_hash(streams.cardinal_id(stream_name))
        rows = []
        for position, message in enumerate(messages, start=current + 1):
            metadata = dict(message.metadata or {})
            correlation = metadata.get("correlationStreamName")
            rows.append(
                StoredMessage(
                    message_id=message.id,
                    stream_name=stream_name,
                    category=category,
                    position=position,
                    type=message.type,
                    data=message.data or {},
                    metadata=metadata,
                    time=time,
                    group_hash=group_hash,
                    correlation=streams.category(correlation) if correlation else None,
                    causation_id=metadata.get("causationMessageId"),
                )
            )
        return rows

    def read_stream(self, stream_name: str, position: int = 0, batch_size: int = 1000) -> list[MessageData]:
        query = self.messages.filter(stream_name=stream_name, position__gte=position).order_by("position")
        return self._rows(query[:batch_size])

    # skillsaw-exempt CQ-PARAM: The MessageStore protocol of ledger-py-core sets these parameters
    def read_category(
        self,
        category: str,
        position: int = 1,
        batch_size: int = 1000,
        correlation: str | None = None,
        consumer_group_member: int | None = None,
        consumer_group_size: int | None = None,
    ) -> list[MessageData]:
        query = self.messages.filter(category=category, global_position__gte=position)
        if correlation is not None:
            query = query.filter(correlation=correlation)
        if consumer_group_size is not None:
            # Integers in the SQL, not binds: MySQL computes `%` with a string operand in floating
            # point, which is not exact for 64-bit hashes. `%%` is `%` in SQL with parameters.
            size, member = int(consumer_group_size), int(consumer_group_member or 0)
            query = query.filter(RawSQL(f"(ABS(group_hash) %% {size}) = {member}", (), output_field=BooleanField()))
        return self._rows(query.order_by("global_position")[:batch_size])

    def last_message(self, stream_name: str) -> MessageData | None:
        found = self._rows(self.messages.filter(stream_name=stream_name).order_by("-position")[:1])
        return found[0] if found else None

    def stream_version(self, stream_name: str) -> int | None:
        version: int | None = self.messages.filter(stream_name=stream_name).aggregate(version=Max("position"))["version"]
        return version

    def message_by_id(self, id: str) -> MessageData | None:
        found = self._rows(self.messages.filter(message_id=id)[:1])
        return found[0] if found else None

    def read_by_causation(self, id: str) -> list[MessageData]:
        return self._rows(self.messages.filter(causation_id=id).order_by("global_position"))

    def clear(self) -> None:
        """Removes each message. For tests."""
        self.messages.all().delete()

    def close(self) -> None:
        """Closes the connection of this thread."""
        connections[self.using].close()

    def _lock(self, category: str) -> None:
        connection = connections[self.using]
        with connection.cursor() as cursor:
            if connection.vendor == "postgresql":
                cursor.execute("SELECT pg_advisory_xact_lock(%s)", [streams.group_hash(category)])
            elif connection.vendor == "mysql":
                # The upsert takes an exclusive lock on the row of the category. InnoDB keeps it
                # until the transaction ends.
                table = connection.ops.quote_name("ledger_messages_locks")
                cursor.execute(
                    f"INSERT INTO {table} (category) VALUES (%s) ON DUPLICATE KEY UPDATE category = category",
                    [category],
                )

    @staticmethod
    def _now() -> datetime:
        now = datetime.now(UTC)
        return now if settings.USE_TZ else now.replace(tzinfo=None)

    @staticmethod
    def _rows(query: QuerySet[StoredMessage]) -> list[MessageData]:
        return [_message(row) for row in query.values_list(*COLUMNS)]


def _message(row: tuple[Any, ...]) -> MessageData:
    global_position, id, stream_name, position, type, data, metadata, time = row
    if time is not None:
        time = time.replace(tzinfo=UTC) if time.tzinfo is None else time.astimezone(UTC)
    return MessageData(
        id=id,
        type=type,
        stream_name=stream_name,
        position=position,
        global_position=global_position,
        data=data,
        metadata=metadata,
        time=time,
    )
