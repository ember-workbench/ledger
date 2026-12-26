# The SQL table

The SQL table adapter of each server package (Active Record, the Django ORM, Kysely) keeps the
messages in one table. The columns are the same in each language, so a Rails app and a Node worker
can use the same table. The default name is `ledger_messages`.

## Columns

| Column            | Type                  | Null | Value                                                        |
| ----------------- | --------------------- | ---- | ------------------------------------------------------------ |
| `global_position` | bigint, auto increment | no  | The primary key. The order of the messages in the table.     |
| `message_id`      | varchar(64)           | no   | The message ID (a UUID). Unique.                             |
| `stream_name`     | varchar(255)          | no   | For example `account-123` or `account:command-123`.          |
| `category`        | varchar(255)          | no   | The part of the stream name before the first `-`.            |
| `position`        | bigint                | no   | The position in the stream, from 0.                          |
| `type`            | varchar(255)          | no   | The message type.                                            |
| `data`            | json                  | no   | The data, with camelCase keys.                               |
| `metadata`        | json                  | no   | The metadata, with camelCase keys.                           |
| `time`            | timestamp(6), UTC     | no   | The time of the write.                                       |
| `group_hash`      | bigint                | no   | `hash_64` of the cardinal ID, for consumer groups.           |
| `correlation`     | varchar(255)          | yes  | The category of `metadata.correlationStreamName`.            |
| `causation_id`    | varchar(64)           | yes  | `metadata.causationMessageId`.                               |

The column is `message_id`, not `id`. Active Record and Django give `id` to the primary key.

The lock table `<table>_locks` has one column, `category` (varchar(255), the primary key). Only
the MySQL adapters use it. Each language must use the same lock, so that a Rails app and a worker
in another language can write to the same table.

## Indexes

| Name                              | Columns                        | Unique |
| --------------------------------- | ------------------------------ | ------ |
| `<table>_message_id`              | `message_id`                   | yes    |
| `<table>_stream_position`         | `stream_name`, `position`      | yes    |
| `<table>_category`                | `category`, `global_position`  | no     |
| `<table>_causation_id`            | `causation_id`                 | no     |

## A write

Each write runs in a transaction (a savepoint when a transaction is open):

1. Lock the category of the stream until the transaction ends.
2. Read the version of the stream: the largest `position`, or null.
3. Compare it with the expected version (-1 means null). If they differ, raise the expected
   version error.
4. If a message ID is in the table, raise the duplicate message ID error.
5. Insert the messages, with positions after the version.

If the insert breaks the `stream_position` index, raise the expected version error. If it breaks
the `message_id` index, raise the duplicate message ID error.

### The category lock

A consumer reads a category in the order of `global_position`. A database gives the value of an
auto increment column when the insert runs, not when the transaction commits. Without a lock, a
transaction can commit after a later transaction of the same category. A consumer that read the
later message moves its position past the earlier message, and does not see it. Message DB has the
same problem, and it locks the category. Ledger does the same:

| Database   | Lock                                                                       |
| ---------- | -------------------------------------------------------------------------- |
| PostgreSQL | `pg_advisory_xact_lock(hash_64(category))`. The lock ends with the transaction. |
| MySQL      | `INSERT INTO <table>_locks (category) VALUES (?) ON DUPLICATE KEY UPDATE category = category`. The upsert locks the row of the category until the transaction ends. |
| SQLite     | None. SQLite has one writer at a time (`BEGIN IMMEDIATE`).                 |

The store suite has a test for this: `a consumer does not skip a message that commits late`. It
fails on PostgreSQL and MySQL when the lock is removed.

## Consumer groups

A member reads the messages where `ABS(group_hash) % size = member`. Put the two integers in the
SQL text, not in bind parameters. MySQL calculates `%` in floating point when an operand is a
string, and the result is not correct for 64-bit hashes.

Each member has its own stream for its position. See
[The positions of a consumer](../conformance/README.md#the-positions-of-a-consumer).
