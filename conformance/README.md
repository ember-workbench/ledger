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

## The positions of a consumer

A consumer has a category, a name and optionally a group (a member, from 0, and a size). A group of
one is a consumer with no group. The type of each message in these streams is `ledger.position`.

| Stream                                        | Has                                        | Data                       |
| --------------------------------------------- | ------------------------------------------ | -------------------------- |
| `<category>:position-<name>`                  | The shared stream: the position of a consumer with no group | `position`  |
|                                               | The start of a group                       | `position`, `groupSize`    |
| `<category>:position-<name>+<member>of<size>` | The position of one member                 | `position`, `groupStart`   |

A category with types joins with `+`: `account:command+position-host+0of2`.

- `position` is the global position of the last message that the consumer handled, or 0.
- `groupSize` is the size of the group that starts after `position`. A rewind and a rebuild with no
  member write the size 1, also when no group is there: each consumer, in a group of each size,
  starts there. Ledger 0.1 ignores the key.
- `groupStart` is the position, in the shared stream, of the start that the member follows. A
  position with a different `groupStart` is not valid.

A member of a group has a number from 0 to the size less one. A consumer with a different number, or
with only one of the member and the size, gives a `ConfigurationError` before its first read. A size
of 1 with no member, and a member 0 with no size, are a consumer with no group.

The rules use the last message of each stream:

1. **A consumer with no group** starts after `position` of the shared stream. If the message has a
   `groupSize` of 2 or more, it starts at the lowest position of that group, and writes it.
2. **A member** follows the start in the shared stream when its `groupSize` is the size of the
   group. If its own position has this `groupStart`, it goes on from there. If not, it starts after
   `position` of the start, and writes that to its own stream.
3. **In each other case, the member writes a new start**, at the lowest position of the consumers
   before it. The write has an expected version. When another member writes first, the member reads
   the shared stream again. The member that writes a start writes one line to the log.
4. **A member that runs keeps its start** when the shared stream gets a position with no `groupSize`,
   or the start of a group of a different size. Then a host of the old deploy still runs. A
   `groupSize` of 1 is a rewind or a rebuild: the member writes a new start (rule 3).

The lowest position of a group is the lowest valid position of its members. A member with no valid
position counts as the `position` of the start. If the shared stream has a position with no
`groupSize`, the lowest position is the lowest of that position and of each position of the members
of the new group. If the shared stream has no message, the group starts at 0.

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
