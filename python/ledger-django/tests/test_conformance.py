"""Both conformance suites on the SQL table store, on each database of the settings."""

from __future__ import annotations

from functools import partial
from typing import Any

import pytest
from django.db import connections

from ledger_core.conformance import RuntimeRunner, StoreRunner, account
from ledger_core.testing import FixedClock
from ledger_django.store import DjangoStore

ALIASES = list(connections.settings)
STORE_CASES = StoreRunner.cases()
RUNTIME_CASES = RuntimeRunner.cases()


def _vendor(alias: str) -> str:
    return connections[alias].vendor


@pytest.mark.parametrize("alias", ALIASES, ids=_vendor)
@pytest.mark.parametrize("case", STORE_CASES, ids=[case["name"] for case in STORE_CASES])
def test_store(case: dict[str, Any], alias: str) -> None:
    runner = StoreRunner(DjangoStore(using=alias), store_factory=lambda: DjangoStore(using=alias))
    if not runner.supported(case):
        pytest.skip(f"The store does not have {case.get('capabilities')}")
    runner.run(case)


@pytest.mark.parametrize("alias", ALIASES, ids=_vendor)
@pytest.mark.parametrize("case", RUNTIME_CASES, ids=[case["name"] for case in RUNTIME_CASES])
def test_runtime(case: dict[str, Any], alias: str) -> None:
    clock = FixedClock("2026-01-01T00:00:00Z")
    runtime = partial(account.runtime, clock=clock)
    RuntimeRunner(DjangoStore(using=alias), runtime, account.AccountProjection, clock=clock).run(case)
