"""Both conformance suites on the memory store."""

from __future__ import annotations

import threading
from functools import partial
from typing import Any

import pytest

from ledger_core import ExpectedVersionError, MemoryStore, MessageData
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


def test_a_write_waits_for_the_write_of_another_thread() -> None:
    """The concurrent case of the store suite passes also with no lock, because the threads almost
    never meet. Here, the second write starts between the check and the append of the first one."""
    outcomes: list[str] = []

    def write(store: MemoryStore) -> None:
        try:
            store.write([MessageData(type="Concurrent")], "account-1", expected_version=-1)
            outcomes.append("ok")
        except ExpectedVersionError:
            outcomes.append("conflict")

    class MeetingStore(MemoryStore):
        second: threading.Thread | None = None

        def _check_writes(self, writes: Any) -> dict[str, int]:
            versions = super()._check_writes(writes)
            if self.second is None:
                self.second = threading.Thread(target=write, args=(self,))
                self.second.start()
                self.second.join(0.2)  # With the lock, the second write cannot end in this time.
            return versions

    store = MeetingStore()
    write(store)
    assert store.second is not None
    store.second.join()
    assert sorted(outcomes) == ["conflict", "ok"]
    assert [message.position for message in store.read_stream("account-1")] == [0]
