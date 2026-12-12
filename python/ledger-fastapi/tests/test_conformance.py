"""Both conformance suites on the SQLAlchemy store, on each database of the environment."""

from __future__ import annotations

from typing import Any

import pytest
from ledger_fastapi_testsupport import NAMES, store_for

from ledger_core.conformance import RuntimeRunner, StoreRunner, account

STORE_CASES = StoreRunner.cases()
RUNTIME_CASES = RuntimeRunner.cases()


@pytest.mark.parametrize("name", NAMES)
@pytest.mark.parametrize("case", STORE_CASES, ids=[case["name"] for case in STORE_CASES])
def test_store(case: dict[str, Any], name: str) -> None:
    store = store_for(name)
    runner = StoreRunner(store)
    if not runner.supported(case):
        pytest.skip(f"The store does not have {case.get('capabilities')}")
    runner.run(case)


@pytest.mark.parametrize("name", NAMES)
@pytest.mark.parametrize("case", RUNTIME_CASES, ids=[case["name"] for case in RUNTIME_CASES])
def test_runtime(case: dict[str, Any], name: str) -> None:
    RuntimeRunner(store_for(name), account.runtime, account.AccountProjection).run(case)
