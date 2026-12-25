---
"@ledger-ts/server": minor
---

Each member of a consumer group now has its own position stream,
`<category>:position-<name>+<member>of<size>`. Before, the members wrote to one stream, and a group
lost messages: commands stayed `pending`, and async views and processes missed events. A host with no
group did not have this defect, and it goes on from its position.

**If you run a consumer group (`groupSize` of 2 or more), read "Upgrade a group of Ledger 0.1" in
`docs/views-and-processes.md`.** The group goes on from its last shared position and logs a warning.
It does not run the commands that it lost before: find them with the query in the guide, then run
`npx ledger-ts rewind <module> host`.

- **A host does not start with a member number that its group does not have.** The members count from 0
  to `groupSize - 1`. Before, such a host read nothing, or the messages of a member had no host, with
  no error. Now `new Host()` and `new Consumer()` throw a `ConfigurationError`, also when a group has a
  size and no member, or a member and no size. `ledger-ts host` needs both options, or none. Look at
  the options of each host before the deploy.
- A change of the size of a group loses no message: the new members start at the lowest position of
  the old members.
- After a rolling deploy, when the last old host is stopped, restart one new host. If you do not, the
  next restart gives the group each message again since the old host stopped. Each start of a group
  writes one line to the log.
- `rewind` and `rebuild` move each member of a group. `rewind --group-member 1 --group-size 2` moves
  only that member.
- `positionStream()` gives the name of the stream.
