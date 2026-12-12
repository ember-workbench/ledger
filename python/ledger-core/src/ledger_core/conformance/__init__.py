"""The runners of the conformance suites (conformance/README.md).

runner = StoreRunner(MyStore())
for case in runner.cases():
    if runner.supported(case):
        runner.run(case)
"""

from __future__ import annotations

import os
import queue
import re
import secrets
import threading
import time as clock
import uuid
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import yaml

from .. import stream_name as streams
from ..cloud_events import to_cloud_event
from ..consumer import Consumer
from ..contract import contract
from ..errors import ConfigurationError, DuplicateMessageIdError, ExpectedVersionError
from ..host import Host
from ..inspector import Inspector
from ..message import format_time
from ..message_data import MessageData
from ..message_store import MessageStore, capabilities
from ..projection import Projection
from ..result import Result
from ..runtime import Runtime
from ..store import EntityStore


class Failure(AssertionError):
    """A step did not give the expected value."""


def root() -> Path:
    """The folder of the YAML suites: LEDGER_CONFORMANCE, the package, or the repository."""
    here = Path(__file__).resolve()
    candidates = [
        os.environ.get("LEDGER_CONFORMANCE"),
        str(here.parent / "suites"),
        *(str(parent / "conformance") for parent in here.parents),
    ]
    for candidate in candidates:
        if candidate and (Path(candidate) / "store").is_dir():
            return Path(candidate)
    raise ConfigurationError("The conformance suites were not found. Set LEDGER_CONFORMANCE.")


def load_cases(suite: str) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for path in sorted((root() / suite).glob("*.yaml")):
        cases.extend(yaml.safe_load(path.read_text("utf-8"))["cases"])
    return cases


TOKEN = re.compile(r"\$(cat|id)\.([a-z0-9_]+)")
INDEX = re.compile(r"\$n(?![a-z])")


def substitute(value: Any, variables: dict[tuple[str, str], str], index: int | None = None) -> Any:
    """Replaces $cat.<name>, $id.<name> and $n in each string of a value."""
    if isinstance(value, str):
        text = value if index is None else INDEX.sub(str(index), value)

        def replace(match: re.Match[str]) -> str:
            key = (match.group(1), match.group(2))
            if key not in variables:
                variables[key] = f"test{secrets.token_hex(5)}" if key[0] == "cat" else str(uuid.uuid4())
            return variables[key]

        return TOKEN.sub(replace, text)
    if isinstance(value, list):
        return [substitute(item, variables, index) for item in value]
    if isinstance(value, dict):
        return {key: substitute(item, variables, index) for key, item in value.items()}
    return value


def mismatch(expected: Any, actual: Any, path: str = "value") -> str | None:
    """Partial matching: each key of an expected object must match. Lists must have equal
    lengths."""
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return f"{path}: expected an object, got {actual!r}"
        for key, value in expected.items():
            problem = mismatch(value, actual.get(str(key)), f"{path}.{key}")
            if problem:
                return problem
        return None
    if isinstance(expected, list):
        if not isinstance(actual, list):
            return f"{path}: expected a list, got {actual!r}"
        if len(expected) != len(actual):
            return f"{path}: expected {len(expected)} items, got {len(actual)}: {actual!r}"
        for index, value in enumerate(expected):
            problem = mismatch(value, actual[index], f"{path}[{index}]")
            if problem:
                return problem
        return None
    if isinstance(expected, bool) or isinstance(actual, bool):
        return None if expected is actual else f"{path}: expected {expected!r}, got {actual!r}"
    return None if expected == actual else f"{path}: expected {expected!r}, got {actual!r}"


def check(expected: Any, actual: Any, label: str) -> None:
    problem = mismatch(expected, actual, label)
    if problem:
        raise Failure(problem)


def message_hash(message: MessageData | None) -> dict[str, Any] | None:
    if message is None:
        return None
    return {
        "id": message.id,
        "type": message.type,
        "stream_name": message.stream_name,
        "position": message.position,
        "global_position": message.global_position,
        "data": message.data,
        "metadata": message.metadata,
        "time": message.time,
    }


class StoreRunner:
    """Runs the store suite on a store adapter. `store_factory` gives a new adapter: a thread of
    a concurrent step uses its own adapter when the adapter needs one connection per thread."""

    ERRORS: dict[str, type[Exception]] = {
        "expected_version": ExpectedVersionError,
        "duplicate_message_id": DuplicateMessageIdError,
    }

    def __init__(self, store: MessageStore, store_factory: Callable[[], MessageStore] | None = None) -> None:
        self.store = store
        self.store_factory = store_factory or (lambda: store)

    @staticmethod
    def cases() -> list[dict[str, Any]]:
        return load_cases("store")

    def supported(self, case: dict[str, Any]) -> bool:
        return set(case.get("capabilities") or []) <= set(capabilities(self.store))

    def run(self, case: dict[str, Any]) -> None:
        variables: dict[tuple[str, str], str] = {}
        for number, raw in enumerate(case["steps"], start=1):
            step = substitute(raw, variables)
            operation, arguments = next((key, value) for key, value in step.items() if key not in ("returns", "raises"))
            label = f"step {number} ({operation})"
            if "raises" in step:
                error_class = self.ERRORS[step["raises"]]
                try:
                    self._perform(operation, arguments or {})
                except error_class:
                    continue
                raise Failure(f"{label}: expected the error {step['raises']}")
            actual = self._perform(operation, arguments or {})
            if "returns" in step:
                check(step["returns"], actual, label)

    def _perform(self, operation: str, args: dict[str, Any]) -> Any:
        store = self.store
        if operation == "write":
            messages = [
                MessageData(
                    type=message["type"],
                    data=message.get("data") or {},
                    metadata=message.get("metadata") or {},
                    **({"id": message["id"]} if message.get("id") else {}),
                )
                for message in args["messages"]
            ]
            return store.write(messages, args["stream"], expected_version=args.get("expected_version"))
        if operation == "read_stream":
            options: dict[str, Any] = {key: args[key] for key in ("position", "batch_size") if key in args}
            return [message_hash(message) for message in store.read_stream(args["stream"], **options)]
        if operation == "read_category":
            options = {
                key: args[key]
                for key in ("batch_size", "correlation", "consumer_group_member", "consumer_group_size")
                if key in args
            }
            if "position" in args:
                options["position"] = self._resolve_position(args["position"])
            return [message_hash(message) for message in store.read_category(args["category"], **options)]
        if operation == "last_message":
            return message_hash(store.last_message(args["stream"]))
        if operation == "stream_version":
            return store.stream_version(args["stream"])
        if operation == "message_by_id":
            return message_hash(store.message_by_id(args["id"]))
        if operation == "read_by_causation":
            return [message_hash(message) for message in store.read_by_causation(args["id"])]
        if operation == "group_hash":
            return streams.group_hash(args["cardinal_id"])
        if operation == "time_of":
            return self._time_of(args["id"])
        if operation == "concurrent_write":
            return self._concurrent_write(args)
        if operation == "late_commit":
            return self._late_commit(args["category"])
        raise Failure(f"The store suite has no operation {operation}")

    def _resolve_position(self, value: Any) -> int:
        if not isinstance(value, dict):
            return int(value)
        message = self.store.message_by_id(value["after"])
        if message is None:
            raise Failure(f"No message has the ID {value['after']}")
        return (message.global_position or 0) + 1

    def _time_of(self, id: str) -> dict[str, Any]:
        message = self.store.message_by_id(id)
        time = message.time if message else None
        utc = isinstance(time, datetime) and time.utcoffset() == timedelta(0)
        near = isinstance(time, datetime) and utc and abs((datetime.now(UTC) - time).total_seconds()) <= 60
        return {"utc": utc, "within_seconds_of_now": 60 if near else None}

    def _concurrent_write(self, args: dict[str, Any]) -> dict[str, int]:
        stream = args["stream"]
        expected = args.get("expected_version")
        gate = threading.Barrier(int(args["writers"]))
        outcomes: list[str] = []
        lock = threading.Lock()

        def writer() -> None:
            adapter = self.store_factory()
            gate.wait()
            try:
                adapter.write([MessageData(type="Concurrent")], stream, expected_version=expected)
                outcome = "ok"
            except ExpectedVersionError:
                outcome = "conflict"
            finally:
                close = getattr(adapter, "close", None)
                if callable(close) and adapter is not self.store:
                    close()
            with lock:
                outcomes.append(outcome)

        threads = [threading.Thread(target=writer) for _ in range(int(args["writers"]))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        return {"succeeded": outcomes.count("ok"), "expected_version_errors": outcomes.count("conflict")}

    def _late_commit(self, category: str) -> dict[str, int]:
        written: queue.Queue[str] = queue.Queue()
        commit: queue.Queue[str] = queue.Queue()
        errors: list[BaseException] = []

        def transaction_a() -> None:
            adapter = self.store_factory()
            try:
                with adapter.transaction():  # type: ignore[attr-defined]
                    adapter.write([MessageData(type="Late")], f"{category}-1")
                    written.put("written")
                    commit.get()
            except BaseException as error:  # noqa: BLE001
                errors.append(error)
                written.put("failed")

        def transaction_b() -> None:
            try:
                self.store_factory().write([MessageData(type="Early")], f"{category}-2")
            except BaseException as error:  # noqa: BLE001
                errors.append(error)

        first = threading.Thread(target=transaction_a)
        first.start()
        written.get()
        second = threading.Thread(target=transaction_b)
        second.start()
        clock.sleep(0.3)

        seen: list[str] = []
        next_position = [1]

        def read() -> None:
            for message in self.store.read_category(category, position=next_position[0]):
                seen.append(message.id)
                next_position[0] = (message.global_position or 0) + 1

        read()
        commit.put("commit")
        first.join()
        second.join()
        if errors:
            raise errors[0]
        read()
        return {"seen": len(set(seen))}


class RuntimeRunner:
    """Runs the runtime suite on the account fixture (conformance/runtime/fixture.md). The store
    must have `clear()`: each case starts with an empty message store.

    `clock` is the clock of the runtime, for the `time` step: a `ledger_core.testing.FixedClock`
    that the runtime factory gives to the runtime."""

    def __init__(
        self,
        store: MessageStore,
        runtime: Callable[[MessageStore], Runtime],
        projection: type[Projection],
        clock: Any = None,
    ) -> None:
        self.store = store
        self.runtime_factory = runtime
        self.projection = projection
        self.clock = clock
        self.runtime: Runtime | None = None
        self.host: Host

    @staticmethod
    def cases() -> list[dict[str, Any]]:
        return load_cases("runtime")

    def run(self, case: dict[str, Any]) -> None:
        self.store.clear()  # type: ignore[attr-defined]
        self.runtime = self.runtime_factory(self.store)
        self.host = Host(self.runtime)
        variables: dict[tuple[str, str], str] = {}
        for number, raw in enumerate(case["steps"], start=1):
            self._run_step(raw, variables, f"step {number}")

    def _run_step(self, raw: dict[str, Any], variables: dict[tuple[str, str], str], label: str, index: int | None = None) -> None:
        if "repeat" in raw:
            repeat = raw["repeat"]
            for n in range(int(repeat["times"])):
                self._run_step(repeat["step"], variables, f"{label} (repeat {n})", n)
            return
        step = substitute(raw, variables, index)
        operation, arguments = next((key, value) for key, value in step.items() if key != "expect")
        actual = self._perform(operation, arguments or {})
        expect = step.get("expect")
        if not expect:
            return
        if isinstance(expect, list):
            check(expect, actual, f"{label} ({operation})")
            return
        expect = dict(expect)
        if operation == "contract":
            expect = {key: sorted(value) if isinstance(value, list) else value for key, value in expect.items()}
        if "count_at_least" in expect:
            minimum = expect.pop("count_at_least")
            if actual["count"] < minimum:
                raise Failure(f"{label} ({operation}): expected at least {minimum}, got {actual['count']}")
        check(expect, actual, f"{label} ({operation})")

    def _perform(self, operation: str, args: dict[str, Any]) -> Any:
        runtime = self.runtime
        assert runtime is not None
        if operation == "send":
            return self._send(args)
        if operation == "time":
            if self.clock is None:
                raise Failure("The runner has no clock: give clock= to the runner")
            self.clock.set(args)
            return None
        if operation == "consume":
            counts = Consumer(self.store, args["category"], name="conformance").run_once(runtime.consume_command)
            return {"handled": counts["handled"], "skipped": counts["skipped"], "unfinished": counts["unfinished"]}
        if operation == "result":
            return self._result_hash(runtime.result(args["id"]))
        if operation == "entity":
            entity, version, info = self._new_store(args.get("category")).fetch(
                args["id"], use_cache=False, schema_version=args.get("schema_version")
            )
            return {**entity.to_data(), "version": version, "snapshot_used": info.snapshot_used}
        if operation == "present":
            return runtime.present(args["name"], args["id"])
        if operation == "stream":
            messages = []
            position = 0
            while True:
                batch = self.store.read_stream(args["name"], position=position, batch_size=500)
                messages.extend(batch)
                if len(batch) < 500:
                    break
                position = (batch[-1].position or 0) + 1
            return {"types": [message.type for message in messages], "count": len(messages)}
        if operation == "write_raw":
            self.store.write(
                [MessageData(type=args["type"], data=args.get("data") or {}, metadata=args.get("metadata") or {})], args["stream"]
            )
            return None
        if operation == "compare_entity":
            with_snapshots, _version, info = self._new_store().fetch(args["id"], use_cache=False)
            full, _version, _info = self._new_store().fetch(args["id"], use_cache=False, snapshots=False)
            equal = with_snapshots.to_data() == full.to_data() and with_snapshots.command_position == full.command_position
            return {"equal": equal, "snapshot_used": info.snapshot_used}
        if operation == "causation":
            batch = self.store.read_stream(args["stream"], position=args["position"], batch_size=1)
            return batch[0].metadata if batch else {}
        if operation == "contract":
            built = contract(runtime)
            return {
                "commands": sorted(command["type"] for command in built["commands"]),
                "events": sorted(event["type"] for event in built["events"]),
                "presenters": sorted(presenter["name"] for presenter in built["presenters"]),
            }
        if operation == "run_host":
            return self._run_host()
        if operation == "rewind":
            self.host.rewind(args["name"])
            return None
        if operation == "view":
            reader: Any = runtime.view_named(args["name"])
            return reader.read(args["id"])
        if operation == "rebuild_view":
            return {"applied": runtime.rebuild_view(args["name"])}
        if operation == "clock":
            at = datetime.fromisoformat(str(args["at"]).replace("Z", "+00:00"))
            return runtime.tick(args["name"], at)
        if operation == "streams":
            return Inspector(runtime).streams(args["category"])
        if operation == "read":
            return Inspector(runtime).read(args["name"], position=args.get("position"), limit=args.get("limit", 100))
        if operation == "replay":
            return Inspector(runtime).replay(args["stream"])
        if operation == "drop_snapshots":
            return {"dropped": Inspector(runtime).drop_snapshots(args["category"], args.get("id"))}
        if operation == "cloud_event":
            batch = self.store.read_stream(args["stream"], position=args["position"], batch_size=1)
            return to_cloud_event(batch[0], source=args["source"]) if batch else None
        raise Failure(f"The runtime suite has no operation {operation}")

    def _run_host(self) -> dict[str, int]:
        """Runs the consumers until a run reads no message."""
        totals: Counter[str] = Counter()
        for _round in range(50):
            counts = self.host.consume()
            if sum(counts.values()) == 0:
                break
            totals.update(counts)
        return {key: totals[key] for key in ("handled", "skipped", "applied", "processed", "ignored", "unfinished")}

    def _send(self, args: dict[str, Any]) -> dict[str, Any]:
        runtime = self.runtime
        assert runtime is not None
        remaining = [int(args.get("interfere") or 0)]
        if remaining[0] > 0:

            def interfere(stream: str) -> None:
                if remaining[0] > 0:
                    remaining[0] -= 1
                    self.store.write([MessageData(type="ledger.test.interference")], stream)

            runtime.before_entity_write = interfere
        try:
            metadata = {"commandTime": format_time(args["time"])} if args.get("time") else {}
            result = runtime.send_command(
                args["type"], data=args.get("data") or {}, id=args.get("id"), mode=args.get("mode"), metadata=metadata
            )
            return self._result_hash(result)
        except Failure:
            raise
        except Exception as error:  # noqa: BLE001 - the suite checks that a send can fail
            return {"status": "error", "error": str(error)}
        finally:
            runtime.before_entity_write = None

    @staticmethod
    def _result_hash(result: Result) -> dict[str, Any]:
        return {
            "status": result.status,
            "events": [event.type for event in result.events],
            "reason": result.reason,
            "replayed": result.replayed,
            "attempts": result.attempts,
        }

    def _new_store(self, category: str | None = None) -> EntityStore:
        if category is None:
            return EntityStore(self.store, self.projection, "account")
        assert self.runtime is not None
        return EntityStore(self.store, self.runtime.store_for(category).projection, category)
