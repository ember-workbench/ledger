"""Both conformance suites on the memory store."""

from __future__ import annotations

from typing import Any

import pytest

from ledger_core import MemoryStore
from ledger_core.conformance import RuntimeRunner, StoreRunner, account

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
    RuntimeRunner(MemoryStore(), account.runtime, account.AccountProjection).run(case)
