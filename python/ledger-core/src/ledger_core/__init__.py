"""Ledger: event sourcing on the server, in classes, for Ember apps.

The Python core. `ledger-django` and `ledger-fastapi` use it.
"""

from . import stream_name
from .cache import Cache
from .casing import camelize, underscore
from .consumer import POSITION_TYPE, Consumer
from .contract import contract, contract_json
from .entity import Entity
from .errors import ConfigurationError, DuplicateMessageIdError, ExpectedVersionError, LedgerError, UnknownMessageTypeError
from .fields import Field, Model, field
from .handler import Handler, handle
from .host import Host
from .message import Command, Event, Message, Rejection, Reservation, follow_metadata, registry
from .message_data import MessageData
from .message_store import MessageStore, capabilities, check_expected_version
from .presenter import Presenter
from .projection import Projection, apply
from .publisher import DovetailPublisher, MemoryPublisher, NullPublisher, Publisher, command_topic, entity_topic, topic_document
from .result import Result
from .runtime import HANDLED_TYPE, INTERNAL_TYPES, RESERVED_TYPE, Runtime
from .store import SNAPSHOT_TYPE, EntityStore, FetchInfo
from .stores.memory import MemoryStore

__version__ = "0.1.0"

__all__ = [
    "HANDLED_TYPE",
    "INTERNAL_TYPES",
    "POSITION_TYPE",
    "RESERVED_TYPE",
    "SNAPSHOT_TYPE",
    "Cache",
    "Command",
    "ConfigurationError",
    "Consumer",
    "DovetailPublisher",
    "DuplicateMessageIdError",
    "Entity",
    "EntityStore",
    "Event",
    "ExpectedVersionError",
    "FetchInfo",
    "Field",
    "Handler",
    "Host",
    "LedgerError",
    "MemoryPublisher",
    "MemoryStore",
    "Message",
    "MessageData",
    "MessageStore",
    "Model",
    "NullPublisher",
    "Presenter",
    "Projection",
    "Publisher",
    "Rejection",
    "Reservation",
    "Result",
    "Runtime",
    "UnknownMessageTypeError",
    "apply",
    "camelize",
    "capabilities",
    "check_expected_version",
    "command_topic",
    "contract",
    "contract_json",
    "entity_topic",
    "field",
    "follow_metadata",
    "handle",
    "registry",
    "stream_name",
    "topic_document",
    "underscore",
]
