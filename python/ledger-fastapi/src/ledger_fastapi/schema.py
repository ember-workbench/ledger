"""The SQL table of docs/sql-table.md, as SQLAlchemy Core tables. A Rails app and a Node worker
can use the same table.

    create_tables(engine)                   # or add `ledger_tables().metadata` to Alembic
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import JSON, BigInteger, Column, DateTime, Engine, Index, Integer, MetaData, String, Table
from sqlalchemy.dialects import mysql, postgresql


@dataclass(frozen=True)
class LedgerTables:
    metadata: MetaData
    messages: Table
    locks: Table


def ledger_tables(name: str = "ledger_messages", metadata: MetaData | None = None) -> LedgerTables:
    """The table of messages, and the lock table `<name>_locks` (MySQL only uses it)."""
    metadata = metadata if metadata is not None else MetaData()
    messages = Table(
        name,
        metadata,
        # SQLite gives a value to an INTEGER PRIMARY KEY only.
        Column("global_position", BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True),
        Column("message_id", String(64), nullable=False),
        Column("stream_name", String(255), nullable=False),
        Column("category", String(255), nullable=False),
        Column("position", BigInteger, nullable=False),
        Column("type", String(255), nullable=False),
        Column("data", JSON, nullable=False),
        Column("metadata", JSON, nullable=False),
        Column(
            "time",
            DateTime()
            .with_variant(postgresql.TIMESTAMP(precision=6), "postgresql")
            .with_variant(mysql.DATETIME(fsp=6), "mysql", "mariadb"),
            nullable=False,
        ),
        Column("group_hash", BigInteger, nullable=False),
        Column("correlation", String(255)),
        Column("causation_id", String(64)),
        Index(f"{name}_message_id", "message_id", unique=True),
        Index(f"{name}_stream_position", "stream_name", "position", unique=True),
        Index(f"{name}_category", "category", "global_position"),
        Index(f"{name}_causation_id", "causation_id"),
    )
    locks = Table(f"{name}_locks", metadata, Column("category", String(255), primary_key=True))
    return LedgerTables(metadata, messages, locks)


def create_tables(engine: Engine, name: str = "ledger_messages") -> LedgerTables:
    tables = ledger_tables(name)
    tables.metadata.create_all(engine)
    return tables


def drop_tables(engine: Engine, name: str = "ledger_messages") -> None:
    tables = ledger_tables(name)
    tables.metadata.drop_all(engine)
