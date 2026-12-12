# The Ledger conformance suites

Two suites in YAML. Each language has a runner that reads these files.

- **The store suite** (`store/`) checks a store adapter. A store adapter that passes it is
  supported.
- **The runtime suite** (`runtime/`) checks a server package: the command runtime, the
  idempotence checks, the store with snapshots, consumers, views, processes and clocks. It uses
  the account fixture (`runtime/fixture.md`). Each server package has the fixture in its tests.
  `runtime/inspector.yaml` checks the inspector of the CLI and the inspect routes.

## The stored form of a message

The suites and the adapters of each language use one stored form, so that Ruby, Python and Node
can read the same streams.

| Field             | Type                     | Note                                                       |
| ----------------- | ------------------------ | ---------------------------------------------------------- |
| `id`              | UUID, lower case         | Unique in the message store                                |
| `type`            | string                   | An explicit type name, for example `Deposited`             |
| `stream_name`     | string                   | `<category>-<id>`. The category can have a type: `account:command` |
| `position`        | integer, from 0          | The place in the stream                                    |
| `global_position` | integer, from 1          | The place in the message store                             |
| `data`            | JSON object              | Keys in camelCase                                          |
| `metadata`        | JSON object              | Keys in camelCase (see below)                              |
| `time`            | UTC time, microseconds   | Set by the store at write                                  |

Each language maps camelCase keys to its own idiom, for example `deposit_id` in Ruby and Python
and `depositId` in TypeScript.

An integer in `data` or `metadata` must be between -(2^53 - 1) and 2^53 - 1. JavaScript reads a
JSON number as a double, so a larger integer changes in a Node server and in the Ember app. Put a
larger value in a string, as Ledger does with positions on the wire.

The metadata keys:

| Key                              | Has                                                                |
| -------------------------------- | ------------------------------------------------------------------ |
| `causationMessageId`             | The ID of the message that caused this message                     |
| `causationMessageStreamName`     | Its stream                                                         |
| `causationMessagePosition`       | Its position in its stream                                         |
| `causationMessageGlobalPosition` | Its global position                                                |
| `commandTime`                    | The time of the command: ISO 8601, UTC, with milliseconds          |
| `correlationStreamName`          | A stream that a process uses to find its own messages              |
| `replyStreamName`                | The stream that wants a reply                                      |
| `schemaVersion`                  | The schema version of the message type (default 1)                 |
| `userId`                         | The user that sent the command                                     |

The runtime writes `commandTime` to each command, from its clock, when the sender did not give
it. A clock gives the start of its interval. The messages that follow a command copy
`commandTime`, `correlationStreamName`, `replyStreamName` and `userId`. So the events of a
command, its `ledger.handled` marker and the commands of a process have the time of the first
command. A handler reads it as `time` (`h.time` in Node), and decides with it, not with the wall
clock. The store sets the `time` of a stored message from its own clock, so the two times can be
different.

## Stream names

- The **category** of `account:command-123+gold` is `account:command`.
- The **ID** is `123+gold`. The **cardinal ID** is the part before the first `+`: `123`.
- The **consumer group** of a stream: `hash` is the first 8 bytes of the MD5 of the cardinal ID,
  read as a signed 64-bit big-endian integer. The member is `abs(hash) % group_size`. This is the
  `hash_64` function of Message DB.

## Deterministic IDs

A process and a clock give each command a version 5 UUID, so a second run sends the same ID and
the runtime replays it. The namespace is `5d34d73d-8361-5ddc-a555-1b104520fee1` (the version 5
UUID of the URL `https://ember-workbench.dev/ledger`). The names:

- A process: `process/<process name>/<event ID>/<key>`. The default key is the index of the
  command in the block of the event, from 0.
- A clock: `clock/<clock name>/<start of the interval in Unix seconds>/<key>`. The default key is
  `<command type>/<entity ID>`.

## The CloudEvents form

The CloudEvents export gives a message in the form of CloudEvents 1.0 in JSON, for other
systems.

| Attribute              | Value                                                       |
| ---------------------- | ----------------------------------------------------------- |
| `specversion`          | `1.0`                                                       |
| `id`                   | The message ID                                              |
| `source`               | Given by the app, for example the URL of its Ledger mount   |
| `type`                 | The message type                                            |
| `subject`              | The stream name                                             |
| `time`                 | The time of the message, RFC 3339 in UTC                    |
| `datacontenttype`      | `application/json`                                          |
| `data`                 | The data                                                    |
| `ledgerposition`       | The position, as a string                                   |
| `ledgerglobalposition` | The global position, as a string                            |
| `ledgerschemaversion`  | The schema version, as a string, when it is not 1           |
| `ledgercausationid`    | The `causationMessageId` metadata, when the message has it  |
| `ledgercorrelation`    | The `correlationStreamName` metadata, when the message has it |

## The YAML format

A file has a list of `cases`. A case has a `name`, optional `capabilities`, and a list of `steps`.
Each step has one operation and one expectation.

### Placeholders

A runner replaces these tokens in each string of a case. The values are new for each run of each
case, so cases do not share streams.

| Token          | Becomes                                                          |
| -------------- | ---------------------------------------------------------------- |
| `$cat.<name>`  | A unique category in camelCase, for example `test3f9a1c2b7e`     |
| `$id.<name>`   | A unique UUID                                                    |
| `$n`           | The index of a `repeat` step, from 0                             |

### Matching

- `returns` with an object: each key in the expectation must match. Keys that the expectation
  does not name are not checked.
- `returns` with a list: the lengths must be equal, and each item must match in order.
- `raises`: the step must fail with that error kind. The kinds are `expected_version` and
  `duplicate_message_id`.
- `global_position` is not compared as a number. A step that needs one uses `{ after: <id> }`,
  which is the global position of that message plus 1.

### Capabilities

A case with `capabilities: [transaction]` runs only on an adapter that declares `transaction`.
The capabilities are `transaction`, `notify` and `consumer_groups`.
