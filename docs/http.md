# HTTP and topics

A Ledger command runs through Scribe's command server (`POST /command-runs`). The Ledger engine
adds two read routes and two Dovetail topics. This document gives what ledger-rails does now,
on Scribe 1.0. [scribe-changes.md](scribe-changes.md) gives the target answers and the Scribe
changes that they need.

## Send a command

```http
POST /scribe/command-runs
Content-Type: application/vnd.api+json
X-Command-Client-Id: 7d1c0a52-3f0e-4c55-9d8e-1f3b8a0c6e21

{ "data": { "type": "command-runs",
            "attributes": { "command": "points.credit",
                            "arguments": { "creditId": "r1", "points": 10 },
                            "context": { "points_account": "a1" } } } }
```

- The Scribe ID of the command is its message type.
- The arguments are the data of the message, with camelCase keys. Their JSON Schema comes from
  the attributes of the command class. When the command has `entity_from`, the entity ID comes
  from that context key, and it is not an argument.
- `X-Command-Client-Id` becomes the message ID of the command (idempotence check 1). Without it,
  the server makes a new ID.

Scribe checks the policy (`403`), the needs and the arguments (`422`) before Ledger writes.

## The answer

The result of the run is the Ledger result:

```json
{ "data": { "type": "command-runs", "id": "<run id>",
            "attributes": { "command": "points.credit", "status": "done",
                            "result": { "commandId": "7d1c0a52-…", "status": "accepted",
                                        "reason": null, "replayed": false,
                                        "events": [{ "id": "…", "type": "points.credited",
                                                     "streamName": "points-a1", "position": "2",
                                                     "globalPosition": "41", "data": { … } }],
                                        "topic": "ledger.command.7d1c0a52-…",
                                        "location": "/ledger/commands/7d1c0a52-…" } } } }
```

Positions are strings, so a JavaScript client does not lose precision.

| Case                                     | Now (Scribe 1.0)                                  | Target                                   |
| ---------------------------------------- | ------------------------------------------------- | ---------------------------------------- |
| Direct mode, handled                     | `201`, `result.status` accepted or rejected       | The same, and `Location`                 |
| Async mode                               | `201`, `result.status` pending, with the topic    | `202`, `{ id, topic }`, `Location`       |
| Direct mode, 3 version conflicts         | `201`, `result.status` unfinished, with the topic | `202`, `{ id, topic }`, `Location`       |
| The same client ID, the same user        | `200`, the first answer (Scribe reply)            | The same, and `Idempotent-Replayed`      |
| The same client ID, no Scribe reply      | `201`, the first result, `replayed: true`         | The same                                 |
| The client ID of another user or command | `409`, code `bad-header`, source the header       | The same                                 |
| Arguments do not match their schema      | `422`, no write                                   | The same                                 |
| The policy refuses the user              | `403`, no write                                   | The same                                 |

A rejection is a result, not an HTTP error: `201` with the status `rejected`, the reason and the
rejection event.

## Read a result

`GET /ledger/commands/<command id>` gives the result: `pending`, `accepted` or `rejected`, with
the events, the topic and the location. Only the user who sent the command can read it. For
another user, and for an unknown ID, the answer is `404`.

## Read a presenter

`GET /ledger/presenters/<name>/<entity id>`:

```json
{ "name": "points_account", "id": "a1", "streamName": "points-a1", "version": "1",
  "data": { "balance": 0, "status": "open" } }
```

The `allowed` policy of the presenter decides (`403`). A presenter with no policy is not served.

## Inspect

`GET /ledger/inspect/categories/<category>` and `GET /ledger/inspect/streams/<stream name>` give
the streams of a category, and the messages of a stream with the entity after each message. The
`inspect_allowed` policy decides (`403`). See [cli.md](cli.md).

## Topics

Ledger publishes after the transaction of the write commits. Each topic is a Dovetail room, and
each message is a JSON:API document.

| Topic                          | Document                                                                  |
| ------------------------------ | ------------------------------------------------------------------------- |
| `ledger.command.<command id>`  | `ledger-command-results`, ID: the command ID, attributes: the result      |
| `ledger.entity.<stream name>`  | `ledger-entity-changes`, ID: the stream name, attributes: stream, version |

A client subscribes to the command topic, then reads the location one time. Thus it does not
lose a result that came before the subscription.

Add `Ledger::Rails.authorize_topic` to the `authorize` hook of Dovetail. A user can join the topic
of a command that the user sent, and the topic of an entity that a presenter allows. A client
cannot write to a Ledger topic.
