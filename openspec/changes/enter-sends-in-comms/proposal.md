## Why

A reply in Comms asks twice before it goes out: "Read it over, then send", then "Slide to send". For words that the person typed themself that is a step too many. In a thread of an agent Enter sends at once, and people expect the same here.

## What Changes

- Enter, or the button, sends a reply that the person wrote themself. Shift and Enter, Alt and Enter, and Return on a phone start a new line, and on a phone the button sends.
- For five seconds a notice offers **Undo**, and so does the conversation. Undo puts the words back into the box, before anything typed there since. An Undo without an answer repeats itself until Dusk answers.
- The server keeps the reply for those five seconds and sends it once, also when the page is closed by then. After a restart a waiting reply gets its five seconds again, as long as that is at most half a minute after the press. Otherwise nothing goes out, and the conversation says so.
- Before a reply leaves, Dusk checks the account's switches, sign-in and whether the conversation was answered or closed in the account itself. Archive waits while a reply is on its way.
- Nothing is tried twice, and nothing new goes out while an earlier reply is unsure. A reply that did not go out comes back with the reason, also in a notice when its message no longer has a box. When the service gave no answer, the conversation asks the person to look there first, as before.
- Words that an agent wrote keep the slide, also when the person put them into the box of their own reply.
- Enter saves a reply to Outlook as a draft at once, with the same words as before.
- A reply in Slack names the person or the channel it goes to. It showed an ID of Slack's.

## Capabilities

### New Capabilities
- `comms-replies`: how a reply from Comms leaves, how it is taken back, and what the person hears of it.

### Modified Capabilities

## Impact

- `server/src/linked-accounts/reply.ts` and the new `outgoing.ts`, one route for Undo, one optional field on a linked conversation. The check that a person confirmed exactly these words (`send-guard.ts`) stays as it is.
- `web/src/lib/comms-sending.ts` (new), `web/src/components/comms/ReplyComposer.tsx`.
- Rule 3 of `CLAUDE.md`, `DESIGN.md`, `docs/features.md`, and what `comms-three-pane` says about the slide.
