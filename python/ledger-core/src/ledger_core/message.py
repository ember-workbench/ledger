"""Commands and events."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, ClassVar

from .casing import camelize
from .errors import ConfigurationError, UnknownMessageTypeError
from .fields import Model
from .message_data import MessageData

FOLLOWED_METADATA = ("correlationStreamName", "replyStreamName", "userId", "commandTime")


class Registry:
    """Finds the class of a message type. Each message class registers its type."""

    def __init__(self) -> None:
        self._types: dict[str, type[Message]] = {}

    def register(self, type_name: str, cls: type[Message]) -> None:
        existing = self._types.get(type_name)
        if existing is not None and existing.__qualname__ != cls.__qualname__:
            raise ConfigurationError(f"The type {type_name} is already registered by {existing.__qualname__}")
        self._types[type_name] = cls

    def find(self, type_name: str) -> type[Message] | None:
        return self._types.get(type_name)

    def fetch(self, type_name: str) -> type[Message]:
        found = self._types.get(type_name)
        if found is None:
            raise UnknownMessageTypeError(f"No message class has the type {type_name}")
        return found


registry = Registry()


def format_time(time: datetime | str) -> str:
    """A time in the form of `commandTime`: ISO 8601, UTC, with milliseconds."""
    value = datetime.fromisoformat(time) if isinstance(time, str) else time
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    value = value.astimezone(UTC)
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def parse_time(value: str) -> datetime:
    """The datetime of a `commandTime` value."""
    return datetime.fromisoformat(value).astimezone(UTC)


def follow_metadata(preceding: Message) -> dict[str, Any]:
    """The causation of a message that follows `preceding`, with its correlation, reply and user."""
    metadata: dict[str, Any] = {
        "causationMessageId": preceding.id,
        "causationMessageStreamName": preceding.stream_name,
        "causationMessagePosition": preceding.position,
        "causationMessageGlobalPosition": preceding.global_position,
    }
    for key in FOLLOWED_METADATA:
        if key in preceding.metadata:
            metadata[key] = preceding.metadata[key]
    return {key: value for key, value in metadata.items() if value is not None}


class Message(Model):
    """The base of commands and events. A message has typed fields (its data), metadata, and
    after a read, the fields of its stored form.

    Each message class declares its type. Class names differ between languages::

        class Deposited(Event):
            type = "Deposited"
            schema_version = 2
            account_id = field.string(required=True)
    """

    type: ClassVar[str] = ""
    schema_version: ClassVar[int] = 1
    #: Changes data of a schema version to the next version: `{1: lambda data: ...}`.
    upcasters: ClassVar[dict[int, Callable[[dict[str, Any]], dict[str, Any]]]] = {}

    id: str | None
    stream_name: str | None
    position: int | None
    global_position: int | None
    time: Any
    metadata: dict[str, Any]

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if "type" in vars(cls) and cls.type:
            registry.register(cls.type, cls)
        if "upcasters" not in vars(cls):
            cls.upcasters = {}

    def __init__(self, **values: Any) -> None:
        self._stored(None)
        super().__init__(**values)

    def _stored(self, message_data: MessageData | None) -> None:
        self.id = message_data.id if message_data else None
        self.stream_name = message_data.stream_name if message_data else None
        self.position = message_data.position if message_data else None
        self.global_position = message_data.global_position if message_data else None
        self.time = message_data.time if message_data else None
        self.metadata = dict(message_data.metadata) if message_data else {}

    @classmethod
    def message_type(cls) -> str:
        if not cls.type:
            raise ConfigurationError(f'{cls.__name__} has no type. Declare it with `type = "Name"`.')
        return cls.type

    @classmethod
    def build(cls, message_data: MessageData) -> Any:
        """Builds a message from its stored form, with the upcasters of the older versions."""
        data = dict(message_data.data or {})
        version = message_data.schema_version
        while version < cls.schema_version:
            upcaster = cls.upcasters.get(version)
            if upcaster:
                data = upcaster(dict(data))
            version += 1
        message = cls.from_data(data)
        message._stored(message_data)
        return message

    @classmethod
    def follow(cls, preceding: Message, **values: Any) -> Any:
        """A new message that follows another (Eventide's `follow`). It copies the fields that
        have the same name, and the causation, correlation, reply and user metadata."""
        message = cls()
        for name in cls.__fields__:
            if name in preceding.__fields__:
                setattr(message, name, getattr(preceding, name))
        for name, value in values.items():
            if name not in cls.__fields__:
                raise TypeError(f"{cls.__name__} has no field {name}")
            setattr(message, name, value)
        message.metadata = follow_metadata(preceding)
        return message

    @classmethod
    def from_data(cls, data: dict[str, Any] | None) -> Any:
        instance = super().from_data(data)
        instance._stored(None)
        return instance

    def to_message_data(self) -> MessageData:
        """The stored form, ready to write."""
        metadata = dict(self.metadata)
        if type(self).schema_version != 1:
            metadata["schemaVersion"] = type(self).schema_version
        return MessageData(id=self.id or str(uuid.uuid4()), type=self.message_type(), data=self.to_data(), metadata=metadata)


class Event(Message):
    """A change that occurred. The name is in the past tense."""


@dataclass
class Reservation:
    """A business key (idempotence check 3). The category is camelCase."""

    category: str
    field: str
    rejection: type[Event]
    reason: str = "duplicate_reference"


@dataclass
class Rejection:
    event: type[Event]
    reasons: list[str]


class Command(Message):
    """A request for a change. A handler can reject it::

    class Deposit(Command):
        type = "account.deposit"
        id_field = "account_id"
        reserve = Reservation("depositReference", "deposit_id", DepositRejected)
        rejects = [Rejection(DepositRejected, ["not_open"])]

        account_id = field.string(required=True)
        deposit_id = field.string(required=True)
        amount = field.integer(required=True)
    """

    #: The category of the entity stream. The handler sets it when the command has none.
    category: ClassVar[str | None] = None
    #: The field that has the ID of the entity.
    id_field: ClassVar[str | None] = None
    #: "direct" (the default) or "async".
    mode: ClassVar[str] = "direct"
    reserve: ClassVar[Reservation | None] = None
    rejects: ClassVar[list[Rejection]] = []
    #: The Scribe catalog entry: the title, the context keys that the command needs, and the
    #: context key that gives the entity ID (it is also a need).
    title: ClassVar[str | None] = None
    needs: ClassVar[list[str]] = []
    entity_from: ClassVar[str | None] = None

    def __init_subclass__(cls, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        if cls.mode not in ("direct", "async"):
            raise ConfigurationError(f"{cls.__name__}: the mode is direct or async")
        if cls.category and "category" in vars(cls):
            cls.category = camelize(cls.category)
        if cls.reserve and "reserve" in vars(cls):
            cls.reserve.category = camelize(cls.reserve.category)

    @classmethod
    def rejections(cls) -> list[Rejection]:
        """The rejection events of the command, with the reason of the reservation."""
        merged: dict[type[Event], list[str]] = {}
        sources = list(cls.rejects)
        if cls.reserve:
            sources.append(Rejection(cls.reserve.rejection, [cls.reserve.reason]))
        for rejection in sources:
            reasons = merged.setdefault(rejection.event, [])
            for reason in rejection.reasons:
                if str(reason) not in reasons:
                    reasons.append(str(reason))
        return [Rejection(event, reasons) for event, reasons in merged.items()]

    @classmethod
    def all_needs(cls) -> list[str]:
        needs = list(dict.fromkeys(cls.needs))
        if cls.entity_from and cls.entity_from not in needs:
            needs.append(cls.entity_from)
        return needs

    @classmethod
    def allowed(cls, user: Any, context: dict[str, str]) -> bool:
        """The policy of the command, for the user and the Scribe context. Override it with a
        static method or a class method. A command with no policy is allowed."""
        return True

    @classmethod
    def is_allowed(cls, user: Any, context: dict[str, str]) -> bool:
        return cls.allowed(user, context) is True

    @classmethod
    def arguments_schema(cls) -> dict[str, Any]:
        """The JSON Schema of the arguments: the data, with no ID field when the ID comes from
        the context."""
        schema = cls.json_schema()
        if not (cls.entity_from and cls.id_field):
            return schema
        key = camelize(cls.id_field)
        return {
            **schema,
            "properties": {name: value for name, value in schema["properties"].items() if name != key},
            "required": [name for name in schema["required"] if name != key],
        }

    def entity_id(self) -> str:
        id_field = type(self).id_field
        if not id_field:
            raise ConfigurationError(f"{type(self).__name__} has no id_field")
        value = getattr(self, id_field)
        if value is None or value == "":
            raise ConfigurationError(f"{type(self).__name__} has no {id_field}")
        return str(value)
