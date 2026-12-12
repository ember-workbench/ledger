"""The engines of the tests: SQLite always; PostgreSQL and MySQL when their URLs are set."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import sessionmaker

from ledger_fastapi.schema import create_tables, drop_tables
from ledger_fastapi.store import SqlAlchemyStore, immediate_transactions


def _url(variable: str, scheme: str) -> str | None:
    value = os.environ.get(variable)
    return None if not value else scheme + value.split("://", 1)[1]


URLS = {
    "sqlite": f"sqlite:///{Path(tempfile.mkdtemp(prefix='ledger-fastapi-')) / 'test.sqlite3'}",
    "postgresql": _url("LEDGER_DATABASE_URL", "postgresql+psycopg://"),
    "mysql": _url("LEDGER_MYSQL_URL", "mysql+mysqldb://"),
}
NAMES = [name for name, url in URLS.items() if url]
_engines: dict[str, Engine] = {}


def engine_for(name: str) -> Engine:
    if name not in _engines:
        url = URLS[name]
        assert url is not None
        if name == "sqlite":
            engine = immediate_transactions(create_engine(url, connect_args={"timeout": 20}, pool_size=25))
        else:
            engine = create_engine(url, pool_size=25, max_overflow=10)
        drop_tables(engine)
        create_tables(engine)
        _engines[name] = engine
    return _engines[name]


def store_for(name: str) -> SqlAlchemyStore:
    return SqlAlchemyStore(sessionmaker(engine_for(name)))


def dispose_all() -> None:
    for engine in _engines.values():
        engine.dispose()
