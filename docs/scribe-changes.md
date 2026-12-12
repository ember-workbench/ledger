# The changes that Ledger needs in Scribe

ledger-rails runs on scribe-rails 1.0 with no changes. These Scribe changes give the target
answers of [http.md](http.md). Each one is a branch in the Scribe repo (phase 15 of the plan).
The Python and TypeScript command servers need the same changes.

| # | Change | Why | Now, in ledger-rails |
| - | ------ | --- | -------------------- |
| 1 | `call` can give an accepted answer: `202` with a body that the command gives. | Async mode and unfinished direct commands answer `202` with `{ id, topic }`. | `201` with `result.status` pending or unfinished. The client reads the status, not the HTTP code. |
| 2 | The command gets the client ID (`client_id`, from `X-Command-Client-Id`). | The client ID is the message ID (check 1). | A Rack middleware keeps the header in `Ledger::Rails::Current`. |
| 3 | A command can set the `Location` of the answer. | The client reads the result at `/ledger/commands/<id>`. | `result.location` in the body. |
| 4 | A replay from the reply table has `Idempotent-Replayed: true`. | The client can tell a replay from a new run. | A Scribe replay answers `200`. A Ledger replay has `replayed: true`. |
| 5 | The palette waits on a Dovetail topic, in place of polling a job. | Async Ledger commands are not Scribe jobs. | The palette shows the pending result. |
| 6 | Undo by a compensating command. | An event is not deleted. The undo of `points.redeem` is `points.refund`. | Ledger commands are not `undoable`. |

## Notes from the Scribe 1.0 source

- `RunsController#run_now` runs `call` in `Scribe::Log.open`, which is a transaction. The Ledger
  writes of a direct command are in that transaction, so Ledger publishes its topics after the
  commit (`ActiveRecord.after_all_transactions_commit`).
- The reply table keys a reply by the user and the client ID. A second user with the same client
  ID does not get the reply. Ledger then finds the command by its message ID, and answers `409`.
- A Scribe `job` command runs `call` in an Active Job, after the request. Ledger async mode does
  not use it: the request writes the command, and the Ledger consumer handles it.
