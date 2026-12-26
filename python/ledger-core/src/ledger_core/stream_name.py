"""Stream names follow Message DB: `<category>-<id>`.

A category can have types after a colon: `account:command-123`. A type after a category that has
types joins with `+`: `account:command+position-1`. The cardinal ID is the part of the ID before
the first `+`.
"""

import hashlib


def build(category: str, id: str, type: str | None = None) -> str:
    category = str(category)
    if type:
        category = f"{category}{'+' if ':' in category else ':'}{type}"
    return f"{category}-{id}"


def category(stream_name: str) -> str:
    return str(stream_name).split("-", 1)[0]


def id(stream_name: str) -> str | None:
    parts = str(stream_name).split("-", 1)
    return parts[1] if len(parts) == 2 else None


def cardinal_id(stream_name: str) -> str | None:
    value = id(stream_name)
    return None if value is None else value.split("+", 1)[0]


def entity_category(value: str) -> str:
    """The category with no types: `account:command` gives `account`."""
    return str(value).split(":", 1)[0]


def command_stream(category_name: str, entity_id: str) -> str:
    return build(category_name, entity_id, type="command")


def snapshot_stream(category_name: str, entity_id: str) -> str:
    return build(category_name, entity_id, type="snapshot")


def position_stream(category_name: str, name: str, member: int = 0, size: int = 1) -> str:
    """The stream of the position of a consumer: `account:position-balances`. Each member of a group
    has its own stream: `account:position-balances+0of2`. A group of one is a consumer with no
    group."""
    return build(category_name, f"{name}+{member}of{size}" if size > 1 else name, type="position")


def group_hash(value: str | None) -> int:
    """The hash_64 function of Message DB: the first 8 bytes of the MD5 of the value, as a
    signed 64-bit big-endian integer."""
    digest = hashlib.md5((value or "").encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big", signed=True)


def group_member(stream_name: str, size: int) -> int:
    return abs(group_hash(cardinal_id(stream_name))) % size
