"""The SQL table store, through SQLAlchemy."""

from __future__ import annotations

from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import Engine, Row, Select, delete, event, exists, func, insert, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ledger_core import DuplicateMessageIdError, ExpectedVersionError, MessageData, check_expected_version
from ledger_core import stream_name as streams

from .schema import LedgerTables, ledger_tables

#: The execution option of a connection that only reads.
READ_OPTION = "ledger_read"


class SqlAlchemyStore:
    """A message store in one SQL table (docs/sql-table.md), through SQLAlchemy. It runs on
    PostgreSQL, MySQL and SQLite::

        store = SqlAlchemyStore(sessionmaker(engine))

    In a Scribe command, the store writes in the session of the run: `bind(session)`. Then the
    events and the Scribe run commit together. With no bound session, each call has its own
    session and commits.

    A write locks the category of its stream until its transaction ends, as Message DB does:

        PostgreSQL  pg_advisory_xact_lock on the hash_64 of the category.
        MySQL       A row lock on the category in the table `<table>_locks`.
        SQLite      One writer at a time. Call `immediate_transactions(engine)`.
    """

    def __init__(self, session_factory: Callable[[], Session], table_name: str = "ledger_messages") -> None:
        self.session_factory = session_factory
        self.tables: LedgerTables = ledger_tables(table_name)
        self._bound: ContextVar[Session | None] = ContextVar(f"ledger_session_{id(self)}", default=None)

    def capabilities(self) -> list[str]:
        return ["transaction", "consumer_groups"]

    @property
    def bound_session(self) -> Session | None:
        return self._bound.get()

    @contextmanager
    def bind(self, session: Session) -> Iterator[Session]:
        """The store uses this session in the block. The owner of the session commits it."""
        token = self._bound.set(session)
        try:
            yield session
        finally:
            self._bound.reset(token)

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """The writes in the block commit together, or none of them commits."""
        if self.bound_session is not None:
            with self.bound_session.begin_nested():
                yield
            return
        with self.session_factory() as session, session.begin(), self.bind(session):
            yield

    @contextmanager
    def _session(self, read: bool = False) -> Iterator[Session]:
        bound = self.bound_session
        if bound is not None:
            yield bound
            return
        with self.session_factory() as session:
            if read:
                # On SQLite, a read starts with a deferred BEGIN: it does not wait for a writer.
                session.connection(execution_options={READ_OPTION: True})
            yield session
            session.commit()

    def write(self, messages: Sequence[MessageData], stream_name: str, expected_version: int | None = None) -> int:
        try:
            with self._session() as session, session.begin_nested():
                self._lock(session, streams.category(stream_name))
                current = self._check(session, messages, stream_name, expected_version)
                rows = _rows_to_insert(messages, stream_name, current)
                if rows:
                    session.execute(insert(self.tables.messages), rows)
                return current + len(rows)
        except IntegrityError as error:
            if "message_id" in str(error.orig):
                raise DuplicateMessageIdError(str(error.orig)) from error
            raise ExpectedVersionError(f"A write to {stream_name} had a version conflict") from error

    def _check(self, session: Session, messages: Sequence[MessageData], stream_name: str, expected_version: int | None) -> int:
        """Checks the expected version and the message IDs of a write. Gives the version of the
        stream, or -1 when it has no messages."""
        table = self.tables.messages
        current = session.scalar(select(func.max(table.c.position)).where(table.c.stream_name == stream_name))
        check_expected_version(expected_version, current, stream_name)
        ids = [message.id for message in messages]
        if len(set(ids)) != len(ids) or session.scalar(select(exists().where(table.c.message_id.in_(ids)))):
            raise DuplicateMessageIdError("A message ID is already in the message store")
        return -1 if current is None else int(current)

    def read_stream(self, stream_name: str, position: int = 0, batch_size: int = 1000) -> list[MessageData]:
        table = self.tables.messages
        query = (
            self._select()
            .where(table.c.stream_name == stream_name, table.c.position >= position)
            .order_by(table.c.position)
            .limit(batch_size)
        )
        return self._rows(query)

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
        table = self.tables.messages
        query = self._select().where(table.c.category == category, table.c.global_position >= position)
        if correlation is not None:
            query = query.where(table.c.correlation == correlation)
        if consumer_group_size is not None:
            # Integers in the SQL, not binds: MySQL computes `%` with a string operand in floating
            # point, which is not exact for 64-bit hashes.
            size, member = int(consumer_group_size), int(consumer_group_member or 0)
            query = query.where(text(f"(ABS(group_hash) % {size}) = {member}"))
        return self._rows(query.order_by(table.c.global_position).limit(batch_size))

    def last_message(self, stream_name: str) -> MessageData | None:
        table = self.tables.messages
        found = self._rows(self._select().where(table.c.stream_name == stream_name).order_by(table.c.position.desc()).limit(1))
        return found[0] if found else None

    def stream_version(self, stream_name: str) -> int | None:
        table = self.tables.messages
        with self._session(read=True) as session:
            version = session.scalar(select(func.max(table.c.position)).where(table.c.stream_name == stream_name))
        return None if version is None else int(version)

    def message_by_id(self, id: str) -> MessageData | None:
        table = self.tables.messages
        found = self._rows(self._select().where(table.c.message_id == id).limit(1))
        return found[0] if found else None

    def read_by_causation(self, id: str) -> list[MessageData]:
        table = self.tables.messages
        return self._rows(self._select().where(table.c.causation_id == id).order_by(table.c.global_position))

    def clear(self) -> None:
        """Removes each message. For tests."""
        with self._session() as session:
            session.execute(delete(self.tables.messages))
            session.execute(delete(self.tables.locks))

    def _lock(self, session: Session, category: str) -> None:
        dialect = session.get_bind().dialect.name
        if dialect == "postgresql":
            session.execute(text("SELECT pg_advisory_xact_lock(:hash)"), {"hash": streams.group_hash(category)})
        elif dialect in ("mysql", "mariadb"):
            # The upsert takes an exclusive lock on the row of the category. InnoDB keeps it until
            # the transaction ends.
            locks = session.get_bind().dialect.identifier_preparer.quote(self.tables.locks.name)
            session.execute(
                text(f"INSERT INTO {locks} (category) VALUES (:category) ON DUPLICATE KEY UPDATE category = category"),
                {"category": category},
            )

    def _select(self) -> Select[Any]:
        table = self.tables.messages
        return select(
            table.c.global_position,
            table.c.message_id,
            table.c.stream_name,
            table.c.position,
            table.c.type,
            table.c.data,
            table.c.metadata,
            table.c.time,
        )

    def _rows(self, query: Select[Any]) -> list[MessageData]:
        with self._session(read=True) as session:
            return [_message(row) for row in session.execute(query).all()]


def _rows_to_insert(messages: Sequence[MessageData], stream_name: str, current: int) -> list[dict[str, Any]]:
    """The table rows of the messages, after the version `current` of the stream."""
    category = streams.category(stream_name)
    time = datetime.now(UTC).replace(tzinfo=None)
    group_hash = streams.group_hash(streams.cardinal_id(stream_name))
    rows: list[dict[str, Any]] = []
    for position, message in enumerate(messages, start=current + 1):
        metadata = dict(message.metadata or {})
        correlation = metadata.get("correlationStreamName")
        rows.append(
            {
                "message_id": message.id,
                "stream_name": stream_name,
                "category": category,
                "position": position,
                "type": message.type,
                "data": message.data or {},
                "metadata": metadata,
                "time": time,
                "group_hash": group_hash,
                "correlation": streams.category(correlation) if correlation else None,
                "causation_id": metadata.get("causationMessageId"),
            }
        )
    return rows


def _message(row: Row[Any]) -> MessageData:
    global_position, id, stream_name, position, type, data, metadata, time = tuple(row)
    if time is not None:
        time = time.replace(tzinfo=UTC) if time.tzinfo is None else time.astimezone(UTC)
    return MessageData(
        id=id,
        type=type,
        stream_name=stream_name,
        position=int(position),
        global_position=int(global_position),
        data=data,
        metadata=metadata,
        time=time,
    )


def immediate_transactions(engine: Engine) -> Engine:
    """SQLite: a transaction starts with BEGIN IMMEDIATE, and savepoints work. Two writers then do
    not get the error "database is locked". A read of the store starts with a deferred BEGIN, so
    it does not wait for a writer. The pysqlite driver needs this setup (see the SQLite page of
    the SQLAlchemy documentation)."""
    if engine.dialect.name != "sqlite":
        return engine

    @event.listens_for(engine, "connect")
    def _connect(dbapi_connection: Any, _record: Any) -> None:
        dbapi_connection.isolation_level = None

    @event.listens_for(engine, "begin")
    def _begin(connection: Any) -> None:
        read = connection.get_execution_options().get(READ_OPTION, False)
        connection.exec_driver_sql("BEGIN" if read else "BEGIN IMMEDIATE")

    return engine
