"""How a runner reads the values of a step, and compares them with the result."""

from __future__ import annotations

import re
import secrets
import uuid
from collections.abc import Iterator
from typing import Any

from ..message_data import MessageData


class Failure(AssertionError):
    """A step did not give the expected value."""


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
    problem = _mismatch_here(expected, actual, path)
    if problem:
        return problem
    for child_path, child, value in _children(expected, actual, path):
        problem = mismatch(child, value, child_path)
        if problem:
            return problem
    return None


def _mismatch_here(expected: Any, actual: Any, path: str) -> str | None:
    """The mismatch of a value itself, not of the values in it."""
    if isinstance(expected, dict):
        return None if isinstance(actual, dict) else f"{path}: expected an object, got {actual!r}"
    if isinstance(expected, list):
        if not isinstance(actual, list):
            return f"{path}: expected a list, got {actual!r}"
        if len(expected) != len(actual):
            return f"{path}: expected {len(expected)} items, got {len(actual)}: {actual!r}"
        return None
    same = expected is actual if isinstance(expected, bool) or isinstance(actual, bool) else expected == actual
    return None if same else f"{path}: expected {expected!r}, got {actual!r}"


def _children(expected: Any, actual: Any, path: str) -> Iterator[tuple[str, Any, Any]]:
    """The path, the expected value and the actual value of each item of an object or a list."""
    if isinstance(expected, dict):
        for key, value in expected.items():
            yield f"{path}.{key}", value, actual.get(str(key))
    elif isinstance(expected, list):
        for index, value in enumerate(expected):
            yield f"{path}[{index}]", value, actual[index]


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
