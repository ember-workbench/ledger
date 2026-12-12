"""The scenarios of the demo (../../scenarios), on the memory store. Each case starts at
2026-01-01T00:00:00Z."""

from __future__ import annotations

from functools import partial
from typing import Any

import pytest
from ledger_core import MemoryStore
from ledger_core.conformance import RuntimeRunner
from ledger_core.testing import FixedClock

import rewards

CASES = rewards.scenarios()


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_scenario(case: dict[str, Any]) -> None:
    clock = FixedClock("2026-01-01T00:00:00Z")
    runner = RuntimeRunner(MemoryStore(), partial(rewards.runtime, clock=clock), rewards.AccountProjection, clock=clock)
    runner.run(case)
