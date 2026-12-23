## Context

`POST /api/onboarding/scan-preview` reads this device's T3 through the history reader and every other paired machine through its live thread list. A machine's list comes as one message on `orchestration.subscribeShell`, right after Dusk connects.

T3 0.1.17 and 0.1.18 take two options for that list. `omitIdleSubagents` leaves out subagent threads that are idle. `omitOlderSettled` leaves out settled threads beyond the 25 newest, unless they are pinned, snoozed or still running something. Dusk shows none of the threads these options leave out.

## Decisions

- **The machines are a list of their own in the answer.** Workspaces can be renamed and merged, and a machine without threads has none. Rejected: a state on each workspace.
- **A fifth state, `signed_out`.** A machine that no longer takes its pairing stays away until the person pairs it again, while an offline one comes back by itself. Rejected: counting both as offline.
- **A machine that sent its list and then went away keeps its number.** Those threads are in the total, so the numbers of all machines add up to it.
- **A scan with a machine still sending is not kept.** An ordinary read a moment later would otherwise miss that machine for twenty seconds. The kept scan also ends when a machine changes its state.
- **Bytes, not messages, show that a list is arriving.** The list is one message, and nothing else gets through until all of it is here, not even the answer to a Ping. So the connection counts as alive while its socket receives anything. Rejected: a longer fixed limit, since any limit is too short for some line and too long for a dead one.
- **A minute without anything but answers to Pings ends a first load.** T3 can take long to put its list together after a restart. Starting over makes it begin again.

## Risks

- A machine that goes away in the middle of its first list shows as connecting for up to a minute. Another route to it still takes over at once.
