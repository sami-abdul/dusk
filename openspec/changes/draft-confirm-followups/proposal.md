## Why

An agent writes a draft, the operator sends it by hand and confirms it in Dusk, or asks for a change. Ten cases were left open after the last three changes here, and one more turned up on the way. Each was tried before this change, most of them on a real T3:

- With two drafts in one message, confirming one and an agent that answers DONE closed the other for good: gone from Comms, and a confirm answered "Draft is already archived".
- "Sent message to Dana Reyes." did not say which of two drafts for that person was meant. The Inbox posted only "Confirmed sent."
- The question about later activity vanished one sync after it was asked, with no answer left to give.
- On a busy machine a confirm from Comms took 4 to 16 seconds. A sync in that time made it answer "The draft changed" although T3 had the message.
- The same change asked for from two pages was posted twice.
- A draft read while the agent was still writing it kept its first half for good, and could never be confirmed.
- When the agent closed its message with RUNNING or FAILED, these lines stayed in the draft, so Copy put them into the text for the person.

## What Changes

- Every note to the agent names its draft: person, channel and the draft's own words.
- One record per note, made before it is sent. The record gives the message its ID in T3, so every try is the same message, also after Dusk was restarted. A later try looks for the first one in T3 before it posts, so nobody has to check the thread.
- Comms sends its notes the way the Inbox does, over the connection to this device's T3 when there is one, and through the `t3` command otherwise. A second try goes another way than the first only when T3 answers and does not have it.
- The same change for the same draft gets the existing question, which shows the earlier request. A different change goes out.
- A draft the operator was just asked about, or whose note failed, stays as it is for 30 minutes, with its card. An archived draft can still be confirmed or sent back, through the same check. Only a confirmed draft is refused.
- A draft and its Inbox card close together and come back together. A card that asks for more than the draft stays open.
- A DONE that answers a note about one draft leaves the drafts the operator has not confirmed or sent back, with their cards. The rest closes as before.
- A draft ends where the agent closes its message. The message itself is shown whole. Drafts that are stored already lose those lines at the next start and keep their state.
- Drafts are taken from finished messages only. A message the operator wrote while the agent was still writing the draft does not bury it.
- A draft stored without its source message is matched to T3 word for word, and then gets the normal check.
- T3 IDs of any length T3 writes are accepted.
- `GET /api/comms/:id/later-activity` runs the check without sending, for the screen to ask before Copy. The screen says when the question stands there, so that no sync closes the draft before it is answered.

This replaces one rule of `draft-later-activity-question`: a draft that a sync or the operator archived is no longer refused.

## Capabilities

### New Capabilities
- `draft-confirm-followups`: which draft a note is about, how often it is posted, and how a draft, its card and its question stay together.

### Modified Capabilities

## Impact

- `server/src/index.ts`, `server/src/db.ts`, `server/src/sync.ts`, `server/src/collectors/t3.ts`, `server/src/actions/t3-dispatch.ts`, `server/src/t3-host/routes.ts`, `server/src/t3-host/adapter.ts`.
- `packages/shared/src/reply-context.ts`, `packages/shared/src/later-activity.ts`, `packages/shared/src/schemas.ts`.
- `web/src/lib/comms-api.ts`, `web/src/components/comms/useDraftActions.ts`: one request when the question before Copy shows. Nothing looks different.
- Three new columns on `dispatched_replies`.
