"""The runners of the conformance suites (conformance/README.md).

runner = StoreRunner(MyStore())
for case in runner.cases():
    if runner.supported(case):
        runner.run(case)
"""

from __future__ import annotations

import os
import queue
import threading
import time as clock
from collections import Counter
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import yaml

from .. import stream_name as streams
from ..cloud_events import to_cloud_event
from ..consumer import POSITION_TYPE, Consumer
from ..contract import contract
from ..errors import ConfigurationError, DuplicateMessageIdError, ExpectedVersionError
from ..host import Host
from ..inspector import Inspector
from ..message import format_time
from ..message_data import MessageData
from ..message_store import MessageStore, all_messages, capabilities
from ..projection import Projection
from ..result import Result
from ..runtime import Runtime
from ..store import EntityStore
from .matching import INDEX as INDEX
from .matching import TOKEN as TOKEN
from .matching import Failure as Failure
from .matching import check as check
from .matching import message_hash as message_hash
from .matching import mismatch as mismatch
from .matching import substitute as substitute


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
            self._run_step(substitute(raw, variables), number)

    def _run_step(self, step: dict[str, Any], number: int) -> None:
        operation, arguments = next((key, value) for key, value in step.items() if key not in ("returns", "raises"))
        label = f"step {number} ({operation})"
        if "raises" in step:
            error_class = self.ERRORS[step["raises"]]
            try:
                self._perform(operation, arguments or {})
            except error_class:
                return
            raise Failure(f"{label}: expected the error {step['raises']}")
        actual = self._perform(operation, arguments or {})
        if "returns" in step:
            check(step["returns"], actual, label)

    def _perform(self, operation: str, args: dict[str, Any]) -> Any:
        """Runs an operation of the suite: the method `_do_<operation>`."""
        method = getattr(self, f"_do_{operation}", None)
        if method is None:
            raise Failure(f"The store suite has no operation {operation}")
        return method(args)

    def _do_write(self, args: dict[str, Any]) -> int:
        messages = [
            MessageData(
                type=message["type"],
                data=message.get("data") or {},
                metadata=message.get("metadata") or {},
                **({"id": message["id"]} if message.get("id") else {}),
            )
            for message in args["messages"]
        ]
        return self.store.write(messages, args["stream"], expected_version=args.get("expected_version"))

    def _do_read_stream(self, args: dict[str, Any]) -> Any:
        options: dict[str, Any] = {key: args[key] for key in ("position", "batch_size") if key in args}
        return [message_hash(message) for message in self.store.read_stream(args["stream"], **options)]

    def _do_read_category(self, args: dict[str, Any]) -> Any:
        names = ("batch_size", "correlation", "consumer_group_member", "consumer_group_size")
        options = {key: args[key] for key in names if key in args}
        if "position" in args:
            options["position"] = self._resolve_position(args["position"])
        return [message_hash(message) for message in self.store.read_category(args["category"], **options)]

    def _do_last_message(self, args: dict[str, Any]) -> Any:
        return message_hash(self.store.last_message(args["stream"]))

    def _do_stream_version(self, args: dict[str, Any]) -> int | None:
        return self.store.stream_version(args["stream"])

    def _do_message_by_id(self, args: dict[str, Any]) -> Any:
        return message_hash(self.store.message_by_id(args["id"]))

    def _do_read_by_causation(self, args: dict[str, Any]) -> Any:
        return [message_hash(message) for message in self.store.read_by_causation(args["id"])]

    @staticmethod
    def _do_group_hash(args: dict[str, Any]) -> int:
        return streams.group_hash(args["cardinal_id"])

    def _do_time_of(self, args: dict[str, Any]) -> dict[str, Any]:
        return self._time_of(args["id"])

    def _do_concurrent_write(self, args: dict[str, Any]) -> dict[str, int]:
        return self._concurrent_write(args)

    def _do_late_commit(self, args: dict[str, Any]) -> dict[str, int]:
        return self._late_commit(args["category"])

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
        self.named_hosts: dict[str, Host] = {}

    @staticmethod
    def cases() -> list[dict[str, Any]]:
        return load_cases("runtime")

    def run(self, case: dict[str, Any]) -> None:
        self.store.clear()  # type: ignore[attr-defined]
        self.runtime = self.runtime_factory(self.store)
        self.host = Host(self.runtime)
        self.named_hosts = {}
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
        if step.get("expect"):
            check(self._expected(operation, step["expect"], actual, label), actual, f"{label} ({operation})")

    @staticmethod
    def _expected(operation: str, expect: Any, actual: Any, label: str) -> Any:
        """The expectation of a step for `check`. The names of a contract have no order, and
        `count_at_least` is a limit: it is checked here."""
        if isinstance(expect, list):
            return expect
        expect = dict(expect)
        if operation == "contract":
            expect = {key: sorted(value) if isinstance(value, list) else value for key, value in expect.items()}
        if "count_at_least" in expect:
            minimum = expect.pop("count_at_least")
            if actual["count"] < minimum:
                raise Failure(f"{label} ({operation}): expected at least {minimum}, got {actual['count']}")
        return expect

    def _perform(self, operation: str, args: Any) -> Any:
        """Runs an operation of the suite: the method `_do_<operation>`."""
        method = getattr(self, f"_do_{operation}", None)
        if method is None:
            raise Failure(f"The runtime suite has no operation {operation}")
        return method(args)

    @property
    def _current(self) -> Runtime:
        assert self.runtime is not None
        return self.runtime

    def _do_send(self, args: dict[str, Any]) -> dict[str, Any]:
        return self._send(args)

    def _do_time(self, time: Any) -> None:
        if self.clock is None:
            raise Failure("The runner has no clock: give clock= to the runner")
        self.clock.set(time)

    def _do_consume(self, args: dict[str, Any]) -> dict[str, int]:
        counts = Consumer(self.store, args["category"], name="conformance").run_once(self._current.consume_command)
        return {"handled": counts["handled"], "skipped": counts["skipped"], "unfinished": counts["unfinished"]}

    def _do_result(self, args: dict[str, Any]) -> dict[str, Any]:
        return self._result_hash(self._current.result(args["id"]))

    def _do_entity(self, args: dict[str, Any]) -> dict[str, Any]:
        entity, version, info = self._new_store(args.get("category")).fetch(
            args["id"], use_cache=False, schema_version=args.get("schema_version")
        )
        return {**entity.to_data(), "version": version, "snapshot_used": info.snapshot_used}

    def _do_present(self, args: dict[str, Any]) -> dict[str, Any]:
        return self._current.present(args["name"], args["id"])

    def _do_stream(self, args: dict[str, Any]) -> dict[str, Any]:
        types = [message.type for message in all_messages(self.store, args["name"])]
        return {"types": types, "count": len(types)}

    def _do_write_raw(self, args: dict[str, Any]) -> None:
        self.store.write(
            [MessageData(type=args["type"], data=args.get("data") or {}, metadata=args.get("metadata") or {})], args["stream"]
        )

    def _do_compare_entity(self, args: dict[str, Any]) -> dict[str, bool]:
        with_snapshots, _version, info = self._new_store().fetch(args["id"], use_cache=False)
        full, _version, _info = self._new_store().fetch(args["id"], use_cache=False, snapshots=False)
        equal = with_snapshots.to_data() == full.to_data() and with_snapshots.command_position == full.command_position
        return {"equal": equal, "snapshot_used": info.snapshot_used}

    def _message_at(self, args: dict[str, Any]) -> MessageData | None:
        batch = self.store.read_stream(args["stream"], position=args["position"], batch_size=1)
        return batch[0] if batch else None

    def _do_causation(self, args: dict[str, Any]) -> dict[str, Any]:
        message = self._message_at(args)
        return message.metadata if message else {}

    def _do_cloud_event(self, args: dict[str, Any]) -> dict[str, Any] | None:
        message = self._message_at(args)
        return to_cloud_event(message, source=args["source"]) if message else None

    def _do_contract(self, _args: Any) -> dict[str, list[str]]:
        built = contract(self._current)
        return {
            "commands": sorted(command["type"] for command in built["commands"]),
            "events": sorted(event["type"] for event in built["events"]),
            "presenters": sorted(presenter["name"] for presenter in built["presenters"]),
        }

    def _host_of(self, args: dict[str, Any]) -> Host:
        """The host of a step: the host of the case, or a member of a group. A member with a name
        in `host` goes on."""
        if "size" not in args:
            return self.host
        name = args.get("host")
        host = self.named_hosts.get(name) if name else None
        host = host or Host(self._current, group_member=args["member"], group_size=args["size"])
        if name:
            self.named_hosts[name] = host
        return host

    def _do_run_host(self, args: dict[str, Any]) -> dict[str, Any]:
        try:
            host = self._host_of(args)
        except ConfigurationError as error:
            return {"status": "error", "error": str(error)}
        return self._run_host(host)

    def _do_rewind(self, args: dict[str, Any]) -> None:
        self._host_of(args).rewind(args["name"])

    def _do_shared_position(self, args: dict[str, Any]) -> None:
        """Writes the global position of a message to a stream, in the form of Ledger 0.1."""
        message = self.store.message_by_id(args["message"])
        if message is None:
            raise Failure(f"No message has the ID {args['message']}")
        self.store.write([MessageData(type=POSITION_TYPE, data={"position": message.global_position})], args["stream"])

    def _do_view(self, args: dict[str, Any]) -> Any:
        reader: Any = self._current.view_named(args["name"])
        return reader.read(args["id"])

    def _do_rebuild_view(self, args: dict[str, Any]) -> dict[str, int]:
        return {"applied": self._current.rebuild_view(args["name"])}

    def _do_clock(self, args: dict[str, Any]) -> dict[str, int]:
        at = datetime.fromisoformat(str(args["at"]).replace("Z", "+00:00"))
        return self._current.tick(args["name"], at)

    def _do_streams(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        return Inspector(self._current).streams(args["category"])

    def _do_read(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        return Inspector(self._current).read(args["name"], position=args.get("position"), limit=args.get("limit", 100))

    def _do_replay(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        return Inspector(self._current).replay(args["stream"])

    def _do_drop_snapshots(self, args: dict[str, Any]) -> dict[str, int]:
        return {"dropped": Inspector(self._current).drop_snapshots(args["category"], args.get("id"))}

    @staticmethod
    def _run_host(host: Host) -> dict[str, int]:
        """Runs the consumers of a host until a run reads no message."""
        totals: Counter[str] = Counter()
        for _round in range(50):
            counts = host.consume()
            if sum(counts.values()) == 0:
                break
            totals.update(counts)
        return {key: totals[key] for key in ("handled", "skipped", "applied", "processed", "ignored", "unfinished")}

    def _send(self, args: dict[str, Any]) -> dict[str, Any]:
        runtime = self._current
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
