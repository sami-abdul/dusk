## Context

The draft send path read the thread fresh before each send and refused when later wording suggested the draft was replaced or retired. Review showed that wording cannot tell a good draft from a stale one, and that guessing either way is unsafe. Only the operator can decide whether something said after a draft changes it.

## Goals / Non-Goals

**Goals:**
- Refuse only on facts the server can prove from T3's rows.
- Ask the operator, with the evidence, when anything came after the draft.
- The same check and question for every path that confirms or revises a draft.

**Non-Goals:**
- Changing how the collector files drafts or retires cards.
- Storing the operator's answer.

## Decisions

- **One statement.** The source row and the newest later row of each kind come from one read of T3 by ID: the newest later user message not in the server's own list, and up to 101 of the newest later assistant messages that mention a draft, and as many that mention DONE. The SQL filters only on those words; the person and channel are matched in code the way the collector reads them, because SQLite's `lower()` leaves letters outside ASCII alone. When 100 rows of a kind came back and none of them matches, an older row might, so the check asks about the newest of them instead of sending. There is no paging.
- **Own messages by record.** `own_t3_messages` and `dispatched_replies.message_id` list the IDs of messages the server sent to a thread: confirmations, revisions, lane switches, request answers and card replies. A message not on that list counts as the operator's, so a missing record can only make the server ask.
- **Liveness.** A row counts only when it has no deleted, cancelled or rolled-back mark, its run is not rolled back, no turn item for it is rolled back or cancelled, and no run that names it as its user message is rolled back. T3 keeps the rows of a rolled-back run, so this is read from the run and turn tables, the same filter T3 applies.
- **The answer by ID.** For I sent this one or Ask for the change anyway, the client repeats the request with `sendAnyway` set to the newest later message's ID. If something newer arrived, the IDs differ and the server asks again. This follows the pattern of `confirmNotDelivered`.
- **Screen.** The existing `Banner` primitives, warning status, above the confirm slider. A confirm comes after the person sent the message by hand, so its answers are "I sent this one" and "Go back"; a revision's are "Ask for the change anyway" and "Go back". Focus moves to "Go back" when the notice opens, and Escape closes it, so Enter alone never confirms. In the Inbox a queued revision reply stays at the head of its queue, marked failed, until the operator answers; "Go back" removes it and puts its text back in an empty composer. That text survives one change of ask on the same card: a sync that moves the card to a newer draft keeps it in the composer, without the old answers, and never sends it by itself. Text typed with no question involved is cleared by a newer ask as on main. "Go back" on a retried interrupted reply closes the question and keeps the interrupted reply and its request ID, so the card is where it was before Retry; if a newer ask then clears that reply, its text goes into the composer when the composer is empty, once, without a mark to carry it again. The Go back mark is kept on the stored reply itself, so it lives and dies with that reply, through a card switch and a reload. In Comms, "Ask for the change anyway" sends the text in the box, falls back to the asked note only when the question came from Retry revision, and is disabled when the box is empty otherwise.

## Risks / Trade-offs

- [A message the server sent but did not record asks once] → I sent this one confirms it; a question is safe where a send is not.
- [A later draft for the same person in another channel does not ask] → Different channels are separate drafts by design; the collector keeps both.
