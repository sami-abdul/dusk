## Why

A draft was refused whenever its wording looked replaced or retired, and the old check guessed from words such as "updated" or "any updates". It blocked good drafts: a scoped "Any updates?" followed by DONE, an Email draft sent after the WhatsApp one for the same person was confirmed, a default taken on another card, and a separate draft that happened to mention "updated venue hours". It also refused on rows that T3 had rolled back or cancelled.

## What Changes

- One check by ID right before a draft is confirmed or sent back for a change, from Comms and from the Inbox, gives one of three answers.
- Refuse (409) only on facts: the draft is no longer pending; its source message is missing, deleted, cancelled or rolled back; its thread is archived or deleted; or the source no longer holds this text. When T3 cannot be read the answer is 503. Nothing is sent.
- Ask (409 with code `later_activity`) when something came after the draft: a later message the operator wrote that the server did not send, a later draft for the same person and channel, or a later DONE from the agent. The answer carries the reason, the newest such message's ID, a short plain excerpt and its time. Nothing is sent.
- Send otherwise.
- The server knows its own messages by its record of what it dispatched, not by their wording. A message it cannot prove is its own counts as the operator's.
- The answer, "I sent this one" for a confirm or "Ask for the change anyway" for a revision, repeats the request naming the newest later message by ID. The server goes ahead only while that is still the newest; otherwise it asks again about the new one. The answer is not stored.
- Rows T3 rolled back or cancelled, including a run linked only through its turn item, never count as later activity.
- The wording rules, the stop words, the housekeeping and follow-up tests in this check, and paging through later rows are removed. The collector's own rules are unchanged.
- Comms and the Inbox show the question as an inline notice above the confirm slider, with "I sent this one" (or "Ask for the change anyway" for a revision) and "Go back". Focus starts on "Go back". A confirm comes after the person sent the message by hand, so the words say so.

## Capabilities

### New Capabilities
- `draft-later-activity-question`: refuse on facts, ask about later activity, and send otherwise, before any draft is confirmed or revised.

### Modified Capabilities

## Impact

- `server/src/collectors/t3.ts`, `server/src/db.ts`, `server/src/index.ts`, `server/src/sync.ts`.
- `packages/shared/src/later-activity.ts`, `packages/shared/src/schemas.ts`.
- `web/src/components/CommsView.tsx`, `web/src/components/inbox/CardDetail.tsx`, `web/src/components/composer/LaterActivityNotice.tsx`, `web/src/components/composer/useMessageQueue.ts`, `web/src/components/composer/DraftConfirmBar.tsx`, `web/src/lib/api.ts`.
- One new table, `own_t3_messages`.
