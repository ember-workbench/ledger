"""Both conformance suites on the memory store."""

from __future__ import annotations

from functools import partial
from typing import Any

import pytest

from ledger_core import MemoryStore
from ledger_core.conformance import RuntimeRunner, StoreRunner, account
from ledger_core.testing import FixedClock

STORE_CASES = StoreRunner.cases()
RUNTIME_CASES = RuntimeRunner.cases()


@pytest.mark.parametrize("case", STORE_CASES, ids=[case["name"] for case in STORE_CASES])
def test_store(case: dict[str, Any]) -> None:
    runner = StoreRunner(MemoryStore())
    if not runner.supported(case):
        pytest.skip(f"The memory store does not have {case.get('capabilities')}")
    runner.run(case)


@pytest.mark.parametrize("case", RUNTIME_CASES, ids=[case["name"] for case in RUNTIME_CASES])
def test_runtime(case: dict[str, Any]) -> None:
    clock = FixedClock("2026-01-01T00:00:00Z")
    runtime = partial(account.runtime, clock=clock)
    RuntimeRunner(MemoryStore(), runtime, account.AccountProjection, clock=clock).run(case)
