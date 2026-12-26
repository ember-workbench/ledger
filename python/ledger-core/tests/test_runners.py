"""The runners of the conformance suites: matching, and the failures that a suite does not have."""

from __future__ import annotations

from typing import Any

import pytest

from ledger_core import MemoryStore, MessageData
from ledger_core.conformance import Failure, RuntimeRunner, StoreRunner, account, check, mismatch


@pytest.mark.parametrize(
    ("expected", "actual", "problem"),
    [
        ({"a": 1}, {"a": 1, "b": 2}, None),
        ({"a": None}, {}, None),
        ({"a": {"b": 1}}, {"a": {"b": 2}}, "value.a.b: expected 1, got 2"),
        ({"a": 1, "b": 1}, {"a": 2, "b": 2}, "value.a: expected 1, got 2"),
        ({"a": 1}, [1], "value: expected an object, got [1]"),
        ({}, None, "value: expected an object, got None"),
        ([1, {"a": 2}], [1, {"a": 2, "b": 3}], None),
        ([1, 2], [1, 3], "value[1]: expected 2, got 3"),
        ([1], [1, 2], "value: expected 1 items, got 2: [1, 2]"),
        ([1], {"0": 1}, "value: expected a list, got {'0': 1}"),
        ([], (), "value: expected a list, got ()"),
        (True, True, None),
        (True, 1, "value: expected True, got 1"),
        (0, False, "value: expected 0, got False"),
        (1, 1.0, None),
        ("a", "b", "value: expected 'a', got 'b'"),
        (None, None, None),
        (None, 0, "value: expected None, got 0"),
    ],
)
def test_mismatch(expected: Any, actual: Any, problem: str | None) -> None:
    assert mismatch(expected, actual) == problem


def test_check_names_the_step() -> None:
    check([1], [1], "step 1")
    with pytest.raises(Failure, match=r"^step 1\[0\]: expected 1, got 2$"):
        check([1], [2], "step 1")


def store_failure(*steps: dict[str, Any]) -> str:
    with pytest.raises(Failure) as failure:
        StoreRunner(MemoryStore()).run({"name": "x", "steps": list(steps)})
    return str(failure.value)


WRITE = {"write": {"stream": "$cat.a-1", "messages": [{"type": "A"}]}}


def test_the_store_runner_gives_a_failure() -> None:
    assert store_failure({**WRITE, "raises": "expected_version"}) == "step 1 (write): expected the error expected_version"
    assert store_failure(WRITE, {**WRITE, "returns": 0}) == "step 2 (write): expected 0, got 1"
    assert store_failure({"nothing": {}}) == "The store suite has no operation nothing"
    assert store_failure({"read_category": {"category": "a", "position": {"after": "x"}}}) == "No message has the ID x"


def test_the_store_runner_does_not_catch_another_error() -> None:
    class Broken(MemoryStore):
        def stream_version(self, stream_name: str) -> int | None:
            raise RuntimeError("broken")

    with pytest.raises(RuntimeError, match="broken"):
        StoreRunner(Broken()).run({"name": "x", "steps": [{"stream_version": {"stream": "a-1"}, "raises": "expected_version"}]})


def test_the_store_runner_reads_with_the_options_of_a_step() -> None:
    store = MemoryStore()
    ids = [MessageData(type="A", metadata={"correlationStreamName": f"c{index % 2}-1"}) for index in range(4)]
    store.write(ids, "a-1")
    runner = StoreRunner(store)
    read = {"category": "a", "position": {"after": ids[0].id}, "correlation": "c1", "batch_size": 1}
    runner.run({"name": "x", "steps": [{"read_category": read, "returns": [{"id": ids[1].id}]}]})
    runner.run({"name": "x", "steps": [{"read_category": {**read, "position": 3}, "returns": [{"id": ids[3].id}]}]})
    runner.run(
        {"name": "x", "steps": [{"read_stream": {"stream": "a-1", "position": 2, "batch_size": 1}, "returns": [{"position": 2}]}]}
    )
    runner.run(
        {
            "name": "x",
            "steps": [{"message_by_id": {"id": "none"}, "returns": None}, {"last_message": {"stream": "b-1"}, "returns": None}],
        }
    )


def runtime_runner() -> RuntimeRunner:
    return RuntimeRunner(MemoryStore(), account.runtime, account.AccountProjection)


def run(*steps: dict[str, Any]) -> None:
    runtime_runner().run({"name": "x", "steps": list(steps)})


def runtime_failure(*steps: dict[str, Any]) -> str:
    with pytest.raises(Failure) as failure:
        run(*steps)
    return str(failure.value)


OPEN = {"send": {"type": "account.open", "data": {"accountId": "a1", "customerId": "c1"}}}
RAW = {"write_raw": {"stream": "$cat.a-1", "type": "Raw"}}


def test_the_runtime_runner_gives_a_failure() -> None:
    assert runtime_failure({"nothing": None}) == "The runtime suite has no operation nothing"
    assert runtime_failure({"time": "2026-01-01T00:00:00Z"}) == "The runner has no clock: give clock= to the runner"
    assert runtime_failure({**OPEN, "expect": {"status": "rejected"}}) == (
        "step 1 (send).status: expected 'rejected', got 'accepted'"
    )
    assert runtime_failure(RAW, {"stream": {"name": "$cat.a-1"}, "expect": {"count_at_least": 2}}) == (
        "step 2 (stream): expected at least 2, got 1"
    )
    assert runtime_failure({"streams": {"category": "account"}, "expect": [{}]}) == (
        "step 1 (streams): expected 1 items, got 0: []"
    )
    assert runtime_failure({"repeat": {"times": 3, "step": {**RAW, "expect": {"n": 1}}}}) == (
        "step 1 (repeat 0) (write_raw): expected an object, got None"
    )


def test_the_runtime_runner_matches_what_a_step_expects() -> None:
    run(
        {"repeat": {"times": 501, "step": {"write_raw": {"stream": "$cat.a-1", "type": "Raw$n", "data": {"n": 1}}}}},
        {"stream": {"name": "$cat.a-1"}, "expect": {"count": 501, "count_at_least": 501}},
        {"causation": {"stream": "$cat.a-1", "position": 900}, "expect": {}},
        {"causation": {"stream": "$cat.a-1", "position": 900}, "expect": {"causationMessageId": None}},
        {"cloud_event": {"stream": "$cat.a-1", "position": 900, "source": "x"}, "expect": {}},
        {"contract": None, "expect": {"presenters": ["account"]}},
        {"send": {"type": "no.such.command"}, "expect": {"status": "error"}},
        OPEN,
        {"present": {"name": "account", "id": "a1"}, "expect": {"balance": 0}},
    )
