## Context

T3's stream `orchestration.subscribeShell`, read in versions 0.1.17 and 0.1.18, sends these kinds of message:

| Kind | When T3 sends it | What Dusk does |
| --- | --- | --- |
| `snapshot` without `resolvedRepositoryIdentityRoots` | first on every connection | takes it as the full list |
| `snapshot` with `resolvedRepositoryIdentityRoots` | after the list when a repository's details were not in it yet, and at each later change of them | changes nothing in the inbox |
| `thread.updated` | a thread started or changed | updates that thread, or removes it when it is archived, settled or not a person's |
| `thread.removed` | a thread was archived or deleted | removes that thread |
| `project.updated`, `project.removed` | a project changed or was deleted. Its threads get their own `thread.removed` | changes nothing |
| `synchronized` | only when asked with `requestCompletionMarker` | changes nothing |
| `cursor`, `thread.patched` | only when asked with `acceptShellDeltas` | changes nothing |
| `snapshot-required` | only to a client that resumes from an earlier point. T3 ends the stream after it | changes nothing. The end of the stream makes Dusk connect again and read a new list |

T3's own web client tells the two `snapshot` messages apart by the same field.

## Decisions

- **The field decides, not the empty list.** A machine whose last thread was archived has an empty full list, and that list is right. Rejected: ignoring empty lists. One exception: the first message of a connection that carries both the field and threads is taken as the list, as T3's client does, so a T3 that always sent the field would still work.
- **A row Dusk cannot read is not a missing row.** The thread and its cards stay. Before, one row in a new shape closed that thread's cards. Dusk then goes by the last row it holds: it follows the thread's live stream when the thread ran then, or reads it once. The next news of the thread starts its live stream, which stays until a row can be read again. Rejected: following every such thread live from the start, since a T3 that changes the shape of all rows would open a stream for each.
- **A row that does not say which thread it is** may be any thread the list does not name. Such a list closes nothing for a thread it does not name. It still takes away the threads whose rows say that they were archived, settled or deleted.
- **A message Dusk cannot read is skipped,** on the thread list and on a single thread's stream. Before, it ended the connection, and the same message ended the next one.
- **A card closed as gone from T3's list says nothing about the ask.** `archived_or_deleted` is recorded when a thread is missing from the list, so nobody answered or replaced the ask. Such a card opens again when what T3 shows proves that the thread waits on it: the list row names the pending request or the failed run, or the messages hold the ask with nothing after it. A full read also opens one it holds no message of, as such a card would have stayed open had the thread never left. Of several closing blocks lost on one thread only the newest opens, since it replaced the others. This is the rule this device's own cards already follow when a settled thread becomes active again.
- **The list alone never opens a closing-block card.** Without message bodies, nothing yet shows whether a later message replaced the ask, so a stale card would show until the read came.
- **No old alert.** The push log already stops a second alert for the same ask. Some of these asks never alerted, because the fault closed them during quiet hours or kept them out altogether, and all of them would alert in one burst. The first start of this version notes the time. An ask written before that, and seen for the first time or opened again after it, is entered in the push log without an alert. A card that stayed open keeps its alert, such as one held back in quiet hours. Rejected: the time of the earlier version's last sync, since asks written between it and the start then alerted at once. Rejected: marking every returning card as alerted, because a thread that is settled and becomes active again later may hold an ask that never alerted.
- **The end of a snooze is stored with the ask.** Dusk knew it only from T3's list. So after a restart the cards of snoozed threads showed until their machine connected. The cards that come back made that worse, since the fault had closed those of snoozed threads too.
- **An ask that T3 no longer sends takes no answer from Dusk, as before.** Of a long thread T3 sends only the latest part. When the ask is not in it, nothing in that read says whether the person answered. T3 says when a person last wrote only in its list, and the row Dusk holds can be behind. An earlier version of this change went by that row, and a second answer could go out. Rejected: reading the row again right before sending. Besides the latest part T3 always sends the thread's last user message, which for an open ask is older than the ask, so that read would be refused all the same.
- **One alert for each failed run.** Such a run can have two cards, one after the other: the run as T3's list names it, and the agent's own report on it. Each sent an alert. The push log now holds the run too, so the card that comes first sends the only alert, also when Dusk starts again in between. Rejected: keeping the first alert back until the thread is read, since that read can fail. The alert may name the first card, so its link also finds the card that took its place.
- **T3's numbers say which message is older.** T3 sends a thread's own messages at once and collects the rows of its list for a moment. So a row from before a run failed, or from before a thread asked for something, can come after the message that says so. Dusk took such a row for news: the run had recovered, or the question was gone. It closed the card, and the next row, which named the run or the question, left it closed. T3 numbers the rows and the thread's own messages alike. A row with a lower number than the thread's last message about its runs now changes nothing about them, and the same goes for its requests. The rest of the row counts. Rejected: leaving out every row that calls an ended run active. T3 can start the same run again under the same ID, when its preparation failed and the person tries again, so such a row can also be true. Rejected: only opening the card again with the next row. The card would blink, and a row that still names the run before it would take the newer run's card away.
- **A full list starts over.** It opens every connection and is newer than all that came before, so the numbers from before it no longer count. A row without a number is taken as a whole, as before.
- **A card that closed because T3 no longer named its ask opens again when T3 names it.** So a run that is tried again and fails again has its card back, and so have the cards that such rows closed before the update. The failure then counts as being from its new end. Otherwise a message the person wrote in between would pass for an answer, and an answer from Dusk would be refused.
- **The thread's own messages say which run it is and when it ended.** Dusk took only the state from them. When a run failed right after the run before it, its card stood for that earlier run until the next row came.
- **A failure is as old as the end of its run.** It was as old as the thread's last change, so a new title after the update made an old failure look new, and it alerted. A T3 that does not say when a run ended still gives the last change.
- **Three tries for a failed read.** After five and fifteen seconds. A thread that is gone fails each time and is then left alone.

## Risks

- An ask written shortly before the update, or while the machine could not be reached before it, comes in without an alert. The card shows in the inbox.
- A run that is tried again under the same ID and fails again has its card back without a second alert, since alerts count by run.
- Dusk stores a snooze from the first list on. A restart before any list came shows the cards of snoozed threads once more, as before.
- After a restart, a thread whose row cannot be read is known by its card alone. The card shows, and it can be answered again once T3 sends a row Dusk can read.
