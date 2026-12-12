"""Adds the test folder to the import path, and closes the engines after the tests."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).parent))

from ledger_fastapi_testsupport import dispose_all  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def engines() -> Iterator[None]:
    yield
    dispose_all()
