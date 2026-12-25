---
"@ledger-ts/server": minor
---

Each member of a consumer group now has its own position stream,
`<category>:position-<name>+<member>of<size>`. Before, the members wrote to one stream, and a group
lost messages: commands stayed `pending`, and async views and processes missed events. A host with no
group is not affected, and nothing changes for it.

**If you run a consumer group (`groupSize` of 2 or more), read "Upgrade a group of Ledger 0.1" in
`docs/views-and-processes.md`.** The group goes on from its last shared position and logs a warning.
It does not run the commands that it lost before: find them with the query in the guide, then run
`npx ledger-ts rewind <module> host`.

- A change of the size of a group loses no message: the new members start at the lowest position of
  the old members.
- `rewind` and `rebuild` move each member of a group. `rewind --group-member 1 --group-size 2` moves
  only that member.
- `positionStream()` gives the name of the stream.
