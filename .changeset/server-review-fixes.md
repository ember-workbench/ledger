---
'@ledger-ts/server': patch
---

Fixes from a review of the whole package.

- A Ledger route with a bad percent-encoding in its path gives 404. Before, it gave 500.
- In a replay, each row has its own copy of a `field.json()` value. Before, when a projection changed the value in place, each row showed the last value.
- `handle()` of the testing kit gives the handler its own copy of the json fields. Before, a handler could change the entity of the result.
- A time with no offset is read as UTC, in time fields, `commandTime` and `FixedClock`. Before, it was read in the time zone of the server. A server in UTC sees no change.
- An integer field refuses an empty text with a `TypeError`. Before, it gave `0`.
- `h.reject()` with an empty reason gives the status `rejected`. Before, the status was `accepted`.
- `host.stop()` and SIGTERM end the wait of a host at once. Before, the host waited to the end of the interval.
- When a store cannot open a transaction, the case of `ledger-ts conformance` fails with the error of the store. Before, the command did not end.
