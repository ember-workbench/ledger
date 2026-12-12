/** The base of the Ledger errors. */
export class LedgerError extends Error {
  override name = 'LedgerError'
}

/** A write gave an expected version that is not the version of the stream. */
export class ExpectedVersionError extends LedgerError {
  override name = 'ExpectedVersionError'
}

/** A write has a message ID that is already in the message store. */
export class DuplicateMessageIdError extends LedgerError {
  override name = 'DuplicateMessageIdError'
}

/** No class has this message type. */
export class UnknownMessageTypeError extends LedgerError {
  override name = 'UnknownMessageTypeError'
}

/** The classes or the settings are not valid. */
export class ConfigurationError extends LedgerError {
  override name = 'ConfigurationError'
}
