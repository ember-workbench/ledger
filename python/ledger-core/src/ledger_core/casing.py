"""The stored form uses camelCase keys. Python code uses snake_case names."""

import re


def camelize(name: str) -> str:
    head, *rest = str(name).split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in rest)


def underscore(name: str) -> str:
    return re.sub(r"([a-z\d])([A-Z])", r"\1_\2", str(name)).lower()
