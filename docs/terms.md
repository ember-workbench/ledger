# The terms

Ledger takes most of its terms from the [Eventide Project](https://eventide-project.org/). This
page gives the nearest part in Eventide, in Axon (Java), in Marten (.NET, with Wolverine for
messages) and in domain-driven design (DDD).

A term maps to the nearest part. The parts are not always the same: read the notes under the
tables.

## Messages and streams

| Ledger                  | Eventide                 | Axon                         | Marten                            | DDD                 |
| ----------------------- | ------------------------ | ---------------------------- | --------------------------------- | ------------------- |
| Command                 | Command message          | Command                      | Command (Wolverine)                | Command             |
| Event                   | Event message            | Event                        | Event                             | Domain event        |
| Rejection event         | Event, for example `WithdrawalRejected` | Exception from the handler | Exception from the handler | Domain event |
| `follow`                | `follow`                 | Correlation data provider    | Correlation and causation IDs     |                     |
| Message store           | Message DB               | Event store (Axon Server)    | Event store on PostgreSQL         | Event store         |
| Stream `<category>-<id>` | Stream                  | Aggregate event stream       | Stream                            | Aggregate instance  |
| Category                | Category                 | Aggregate type               | Stream type (aggregate type)      | Aggregate type      |
| Command stream `<category>:command-<id>` | Command stream | Command bus (not stored) | Durable inbox (Wolverine)   |                     |
| Topic                   |                          | Subscription query update    |                                   |                     |

## Entities

| Ledger              | Eventide                 | Axon                            | Marten                              | DDD                 |
| ------------------- | ------------------------ | ------------------------------- | ----------------------------------- | ------------------- |
| Entity              | Entity                   | Aggregate                       | Aggregate                           | Aggregate           |
| Projection          | Projection               | `@EventSourcingHandler` methods | `Apply` methods, single stream projection | Rehydration   |
| Store               | Entity store             | Event sourcing repository       | `AggregateStreamAsync`, `FetchForWriting` | Repository    |
| Snapshot            | Entity snapshot          | Snapshot                        | Inline projection document          |                     |
| Cache               | Entity cache             | Caching repository              | Identity map                        |                     |
| Presenter           |                          | Query handler                   | Projection document                 | Query               |

## Handlers and consumers

| Ledger              | Eventide                       | Axon                                | Marten                          | DDD                    |
| ------------------- | ------------------------------ | ----------------------------------- | ------------------------------- | ---------------------- |
| Handler             | Handler                        | `@CommandHandler` method            | Wolverine aggregate handler     | Application service    |
| Consumer            | Consumer                       | Event processor                     | Async daemon                    | Event subscriber       |
| Position stream     | Position store                 | Token store                         | Event progression table         |                        |
| Host                | Component host                 | Application with the Axon config    | Host of the async daemon        |                        |
| View                | View data                      | Query model (`@EventHandler`)       | Multi-stream projection         | Read model             |
| Process             | A handler that sends commands  | Saga                                | Wolverine saga                  | Process manager        |
| Clock               |                                | Deadline manager, event scheduler   | Wolverine scheduled messages    |                        |

## Idempotence and concurrency

| Ledger                       | Eventide                                   | Axon                              | Marten                         | DDD                      |
| ---------------------------- | ------------------------------------------ | --------------------------------- | ------------------------------ | ------------------------ |
| Message ID (client ID)       | Message ID                                 | Message identifier                | Wolverine envelope ID          |                          |
| Command position (`ledger.handled`) | Sequence check of the entity        |                                   |                                |                          |
| Reservation stream           | A stream written with an expected version  | Set-based validation table        | Unique index on a document     | Set validation           |
| Expected version             | Expected version                           | Aggregate version                 | Expected version (optimistic concurrency) | Optimistic concurrency |

## Notes

- **Eventide** is the nearest. Ledger takes from it the entity, the projection, the store with a
  cache and snapshots, the handler, the consumer with a position stream, `follow`, the category
  and the command stream. Ledger adds the presenter, the topics and the Ember client. Eventide has
  no clock: a clock is a component that a scheduler runs.
- **Axon** puts the handler methods on the aggregate class. Ledger keeps the handler in its own
  class, as Eventide does, so the entity has only data and the projection has only `apply`.
- **Marten** stores events in PostgreSQL, and Wolverine handles the messages. Ledger keeps the
  events in one table on PostgreSQL, MySQL or SQLite, and the commands in streams of the same
  table.
- **DDD** gives the names of patterns. It has no library parts. An entity of Ledger is
  an aggregate of DDD: one consistency boundary, with one stream.
