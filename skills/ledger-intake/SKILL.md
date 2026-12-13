---
name: ledger-intake
description: Run an intake for a new event-sourced component of a Ledger app (Rails, Django, FastAPI or Node), then write its messages, entity, projection, handler, views, processes, clocks and runtime scenarios. Use when someone wants to add a Ledger component, model a domain with commands and events, or asks "what events do I need".
---

# Ledger intake

This skill asks questions about a new component, then writes the code and the tests. A component
is one entity type with its commands, events, projection and handler. Ledger is in
`https://github.com/ember-workbench/ledger`. Its terms are in `docs/plan.md` ("Terms").

Write in Simplified Technical English: short sentences, one instruction in each sentence, the
active voice, no em dashes and no filler.

## 1. Read the app

Before you ask a question, find out:

- the server: Rails (`ledger-rails`), Django (`ledger-django`), FastAPI (`ledger-fastapi`) or
  Node (`@ledger-ts/server`),
- the components that the app has now (`Ledger::Handler` subclasses, `Handler` subclasses, or
  `handler(...)` calls),
- the message store and the presenters that the Ember app uses.

Do not ask a question that the code answers.

## 2. Ask the questions

Ask in the question UI of the session (AskUserQuestion), up to 4 questions at a time. Give 2 to 4
options for each question. Put the option that you recommend first, with "(Recommended)" after
its label. Ask again when an answer opens a new question.

Ask about each of these subjects. Skip a subject that does not apply.

| Subject        | What to find out                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The entity     | Its name, its ID (one value, or a compound ID such as `program+member`), and its states.                                                                 |
| The commands   | Each change that a user or a system asks for. For each: direct (`201`) or async (`202` and a topic), the fields, and who can send it (the policy).       |
| The rejections | Each reason that a command can fail, as a reason code, for example `insufficient_points`.                                                                |
| The events     | One event for each fact. The fields that a later reader needs, so a reader does not read another stream.                                                 |
| Business keys  | The fields that must be unique across entities, for example a purchase reference. Each is a reservation stream (idempotence check 3).                    |
| Time           | The rules that use the time. The handler gets the time of the command. The entity does not read the clock.                                               |
| Views          | The tables that pages read. For each: inline (in the transaction of the events) or async (in the host).                                                  |
| Processes      | The work across two entities, for example a transfer. The events that start it, the commands that it sends, and what it does when a command is rejected. |
| Clocks         | The work at an interval, for example expiry. The interval, and the view that the clock reads.                                                            |
| Presenters     | The fields of the entity that the Ember app shows, and the policy.                                                                                       |
| Snapshots      | The interval. 100 events is the default.                                                                                                                 |

## 3. Write the plan

Write the answers as tables, in the style of `docs/plan.md` ("The demo: a rewards points
registry"):

- the rules, as a list,
- the messages: command, mode, events,
- the views: name, rows, used by,
- the scenarios: one sentence for each rule.

Show the plan, and ask for changes before you write code.

## 4. Write the code

Use the idioms of the server. The examples in each package README show them.

1. The messages: one class (or `command(...)` / `event(...)`) for each command and event.
   Commands that cause events use `follow`.
2. The entity, with its fields, its schema version and its snapshot interval.
3. The projection: one `apply` for each event.
4. The handler: one `handle` for each command. A handler reads the entity, then writes events or
   one rejection. It does not read other entities.
5. The reservations of the business keys.
6. The views, the processes and the clocks. A view keeps the position of its last event in each
   row, and ignores an event at or before it. A process and a clock send commands with
   `send_command` (`sendCommand`), so their IDs are deterministic.
7. The presenters, with a policy. A presenter with no policy is not served.

## 5. Write the tests

- One test for each rule with the testing kit: `handle(...)` for a handler, `project(...)` for a
  projection, and `Harness` for a process or a clock. See `docs/testing.md`.
- One scenario for each rule, in the YAML format of `conformance/runtime/` when the app runs the
  same scenarios on more than one server.
- A property test when the component has a sum that must hold, for example a balance that is not
  less than zero.

Run the tests. Then run `contract` (for example `bin/rails ledger:contract`) and the
`ledger-ember-types` generator, so the Ember app gets the new types.

## 6. Report

Give the files that you wrote, the test results, and the questions that are still open.
