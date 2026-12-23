## Context

T3's stream `orchestration.subscribeShell`, read in versions 0.1.17 and 0.1.18, sends these kinds of message:

| Kind | When T3 sends it | What Dusk does |
| --- | --- | --- |
| `snapshot` without `resolvedRepositoryIdentityRoots` | first on every connection | takes it as the full list |
| `snapshot` with `resolvedRepositoryIdentityRoots` | after the list when a repository's details were not in it yet, and at each later change of them | changes nothing |
| `thread.updated` | a thread started or changed | updates that thread, or removes it when it is archived, settled or not a person's |
| `thread.removed` | a thread was archived or deleted | removes that thread |
| `project.updated`, `project.removed` | a project changed or was deleted. Its threads get their own `thread.removed` | changes nothing |
| `synchronized` | only when asked with `requestCompletionMarker` | changes nothing |
| `cursor`, `thread.patched` | only when asked with `acceptShellDeltas` | changes nothing |
| `snapshot-required` | only to a client that resumes from an earlier point. T3 ends the stream after it | changes nothing. The end of the stream makes Dusk connect again and read a new list |

T3's own web client tells the two `snapshot` messages apart by the same field.

## Decisions

- **The field decides, not the empty list.** A machine whose last thread was archived has an empty full list, and that list is right. Rejected: ignoring empty lists. One exception: the first message of a connection that carries both the field and threads is taken as the list, as T3's client does, so a T3 that always sent the field would still work.
- **A row Dusk cannot read is not a missing row.** The thread and its cards stay as they were. Before, one row in a new shape closed that thread's cards.
- **A message Dusk cannot read is skipped.** Before, it ended the connection, and the same message ended the next one.
- **A card closed as gone from T3's list says nothing about the ask.** `archived_or_deleted` is recorded when a thread is missing from the list, so nobody answered or replaced the ask. Such a card opens again when what T3 shows proves that the thread waits on it: the list row names the pending request or the failed run, or the messages hold the ask with nothing after it. A full read also opens one it holds no message of, as such a card would have stayed open had the thread never left. Of several closing blocks lost on one thread only the newest opens, since it replaced the others. This is the rule this device's own cards already follow when a settled thread becomes active again.
- **The list alone never opens a closing-block card.** Without message bodies, nothing yet shows whether a later message replaced the ask, so a stale card would show until the read came.
- **No old alert.** The push log already stops a second alert for the same ask. Some of these asks never alerted, because the fault closed them during quiet hours or kept them out altogether, and all of them would alert in one burst. The first start of this version records when the earlier version last synced. An ask written before that, and seen for the first time or opened again after it, is entered in the push log without an alert. A card that stayed open keeps its alert, such as one held back in quiet hours. Rejected: marking every returning card as alerted, because a thread that is settled and becomes active again later may hold an ask that never alerted.
- **Three tries for a failed read.** After five and fifteen seconds. A thread that is gone fails each time and is then left alone.

## Risks

- An ask written while the machine could not be reached, just before the update, comes in without an alert. The card shows in the inbox.
