"""The errors of Ledger."""


class LedgerError(Exception):
    """The base of the Ledger errors."""


class ExpectedVersionError(LedgerError):
    """A write gave an expected version that is not the version of the stream."""


class DuplicateMessageIdError(LedgerError):
    """A write has a message ID that is already in the message store."""


class UnknownMessageTypeError(LedgerError):
    """No class has this message type."""


class ConfigurationError(LedgerError):
    """The classes or the settings are not valid."""
