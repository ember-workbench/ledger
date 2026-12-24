"""Typed fields for messages, entities and values.

A field has a snake_case name in Python and a camelCase key in the stored form::

    class Lot(Model):
        id = field.string()
        points = field.integer(default=0)
        expires_time = field.time()

The types are string, integer, number, boolean, time, date and json, or a Model class (a nested
value). `array=True` makes a list of the type.
"""

from __future__ import annotations

import builtins
import copy
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any, ClassVar

from .casing import camelize
from .errors import ConfigurationError

TYPES = ("string", "integer", "number", "boolean", "time", "date", "json")


def in_utc(value: datetime) -> datetime:
    """The time in UTC. A time with no offset is in UTC already, whatever the zone of the server."""
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def dump_time(value: datetime) -> str:
    """An ISO 8601 time in UTC, with microseconds."""
    return in_utc(value).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def load_time(value: str) -> datetime:
    return in_utc(datetime.fromisoformat(value.replace("Z", "+00:00")))


@dataclass
class Field:
    type: str | builtins.type[Model] = "json"
    array: bool = False
    default: Any = None
    required: bool = False
    enum: list[str] | None = None
    name: str = ""
    key: str = ""

    def __set_name__(self, owner: builtins.type, name: str) -> None:
        self.name = name
        self.key = camelize(name)

    def default_value(self) -> Any:
        value = self.default() if callable(self.default) else self.default
        return copy.deepcopy(value) if isinstance(value, list | dict | Model) else value

    @property
    def nested(self) -> bool:
        return isinstance(self.type, type) and issubclass(self.type, Model)

    def dump(self, value: Any) -> Any:
        if value is None:
            return None
        if self.array:
            return [self._dump_one(item) for item in value]
        return self._dump_one(value)

    def load(self, value: Any) -> Any:
        if value is None:
            return None
        if self.array:
            return [self._load_one(item) for item in value]
        return self._load_one(value)

    def _dump_one(self, value: Any) -> Any:
        if self.type == "time":
            return value if isinstance(value, str) else dump_time(value)
        if self.type == "date":
            return value if isinstance(value, str) else value.isoformat()
        if self.type == "integer":
            return int(value)
        if self.nested:
            return value.to_data() if isinstance(value, Model) else value
        return value

    def _load_one(self, value: Any) -> Any:
        if self.type == "time":
            return load_time(value) if isinstance(value, str) else value
        if self.type == "date":
            return date.fromisoformat(value) if isinstance(value, str) else value
        if self.type == "integer":
            return int(value) if isinstance(value, str) else value
        if self.nested:
            return self.type.from_data(value) if isinstance(value, dict) else value  # type: ignore[union-attr]
        return value

    def json_type(self) -> str:
        if self.array:
            return "array"
        if self.nested:
            return "object"
        return str(self.type)

    def schema(self) -> dict[str, Any]:
        one: dict[str, Any]
        if self.nested:
            one = self.type.json_schema()  # type: ignore[union-attr]
        else:
            one = {
                "string": {"type": "string"},
                "integer": {"type": "integer"},
                "number": {"type": "number"},
                "boolean": {"type": "boolean"},
                "time": {"type": "string", "format": "date-time"},
                "date": {"type": "string", "format": "date"},
            }.get(str(self.type), {})
        if self.enum:
            one = {**one, "enum": [str(value) for value in self.enum]}
        return {"type": "array", "items": one} if self.array else one


def _make(kind: str) -> Callable[..., Any]:
    def make(*, array: bool = False, default: Any = None, required: bool = False, enum: list[str] | None = None) -> Any:
        return Field(type=kind, array=array, default=default, required=required, enum=enum)

    make.__name__ = kind
    return make


class _FieldFactory:
    string = staticmethod(_make("string"))
    integer = staticmethod(_make("integer"))
    number = staticmethod(_make("number"))
    boolean = staticmethod(_make("boolean"))
    time = staticmethod(_make("time"))
    date = staticmethod(_make("date"))
    json = staticmethod(_make("json"))

    @staticmethod
    def value(model: type[Model], *, array: bool = False, default: Any = None, required: bool = False) -> Any:
        """A nested value: a Model class."""
        return Field(type=model, array=array, default=default, required=required)


field = _FieldFactory()


class Model:
    """A class with typed fields and a stored form."""

    __fields__: ClassVar[dict[str, Field]] = {}

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        fields: dict[str, Field] = {}
        for base in reversed(cls.__mro__[1:]):
            fields.update(getattr(base, "__fields__", {}))
        for name, value in list(vars(cls).items()):
            if isinstance(value, Field):
                if not (value.nested or value.type in TYPES):
                    raise ConfigurationError(f"{cls.__name__}: the type of {name} is not known: {value.type!r}")
                fields[name] = value
        cls.__fields__ = fields

    def __init__(self, **values: Any) -> None:
        self._assign_defaults()
        for name, value in values.items():
            if name not in self.__fields__:
                raise TypeError(f"{type(self).__name__} has no field {name}")
            setattr(self, name, value)

    def _assign_defaults(self) -> None:
        for name, spec in self.__fields__.items():
            setattr(self, name, spec.default_value())

    @classmethod
    def from_data(cls, data: dict[str, Any] | None) -> Any:
        """Builds an instance from the stored form. Keys that no field has are ignored (a weak
        schema reader)."""
        instance = cls.__new__(cls)
        instance._assign_defaults()
        data = data or {}
        for name, spec in cls.__fields__.items():
            if spec.key in data:
                setattr(instance, name, spec.load(data[spec.key]))
        return instance

    def to_data(self) -> dict[str, Any]:
        """The stored form: a dict with camelCase keys."""
        return {spec.key: spec.dump(getattr(self, name)) for name, spec in self.__fields__.items()}

    @classmethod
    def json_schema(cls) -> dict[str, Any]:
        """The JSON Schema of the stored form."""
        return {
            "type": "object",
            "properties": {spec.key: spec.schema() for spec in cls.__fields__.values()},
            "required": [spec.key for spec in cls.__fields__.values() if spec.required],
        }

    @classmethod
    def contract_fields(cls) -> list[dict[str, Any]]:
        """The fields for the contract."""
        out = []
        for spec in cls.__fields__.values():
            entry: dict[str, Any] = {"name": spec.key, "type": spec.json_type()}
            if spec.array or spec.nested:
                entry["of"] = spec.type.__name__ if spec.nested else str(spec.type)  # type: ignore[union-attr]
            if spec.required:
                entry["required"] = True
            if spec.enum:
                entry["enum"] = [str(value) for value in spec.enum]
            out.append(entry)
        return out

    def __eq__(self, other: object) -> bool:
        return type(other) is type(self) and other.to_data() == self.to_data()

    def __hash__(self) -> int:
        return hash((type(self), repr(self.to_data())))

    def __repr__(self) -> str:
        values = ", ".join(f"{name}={getattr(self, name)!r}" for name in self.__fields__)
        return f"{type(self).__name__}({values})"
