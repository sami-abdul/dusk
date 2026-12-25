## Why

Comms decides whose turn a conversation is by matching words between an older question and a later answer. When the person answers in other words, the older question stays open for good. When somebody writes a report, an apology or a note that needs nothing, it still lands under "Waiting on you".

Background tidying already asks a plan to clear answered chats, but three word gates keep the plan from seeing most of them: any question mark (even inside a link), common words like "need" or "share", a photo, or a long message. And it only runs hours later, and can only clear conversations that were answered, never reports or apologies.

## What Changes

- **Exact first look.** A conversation's first look rests on facts alone: the last message or reaction of the person's own settles everything up to it, an internal comment does not settle an external message, and a teammate's public answer in a shared inbox settles it. Only what others wrote after that place counts as waiting, with the existing filters for machines, closing thanks and words for somebody else. No word-likeness matching for the operator's own turn.
- **The plan reads who waits.** Within seconds of new messages arriving, the plan picked for tidying reads batches of conversations (up to 12 chats per question, newest first) through `PlanAtOnce`. Before deciding whose turn it is, the plan checks `youAuthors` against Dusk's known own names (`comms/me.ts`) so messages written by the person under another spelling count as their own. For each chat it says whether others still wait (`yes`, `no`, or `unsure`), which message it has waited since, a future day (`until`) when the person promised to follow up at a named time, what they want in one plain sentence, or why nobody waits.
- **Strict safety checks.** Message text goes out as data only, without links or keys, separated by random borders. Code checks every ID, message number, length, and that no link, address or long number was invented. A voice note after the person's last word or reaction is never cleared as "no", `unsure` leaves each chat where the first look has it (never naming the person themself), and an `unparsed` note row may be cleared but is never put onto the waiting list. A reading never sends anything, never overrides a dismissal or archive, and never clears more than what it read.
- **Stored readings and Undo.** Readings are kept per chat and content hash in `comms_turns`. When the plan clears a chat, Recent activity records the reason with Undo, and Undoing prevents the same messages from being cleared again. When the plan finds something still open after an own message, the chat comes back to "Waiting on you" without ringing an alert.
- **Panel display.** The person's status line shows what they want, counted from the waiting message, and shows the plan's reason when nobody waits.
- **Updated disclosure and consent.** Because putting a chat back requires reading conversations in which somebody wrote something new (not only ones the first look calls waiting), the tidying disclosure is updated and a consent mark tracks agreement. Without that mark, only conversations waiting by the first look are read.
- **Comparison script and made-up cases.** A read-only command compares stored state, exact first look and the plan on a database copy or on a made-up set of chats with expected answers, with a `--numbers` mode that prints no message words.

## Capabilities

### New Capabilities
- `plan-says-whose-turn`: exact first-look turn rules, immediate plan readings of who waits in Comms, stored turn readings with Undo, panel wording, consent scope, and comparison command.

### Modified Capabilities

## Impact

- `packages/shared`: updated tidying disclosure wording and a consent mark for reading conversations with new messages.
- `server/src/comms/`: `first-look.ts`, `turn-question.ts`, `turn-reading.ts`, `turns.ts`, `turns-compare.ts`, updates to `about.ts`, `people.ts`, and `summaries.ts`, plus made-up set `server/src/comms/__tests__/who-waits.json`.
- `server/src/collectors/comms.ts`: `classifyConversation` and `openMessages` use the exact first look; old operator/teammate word-likeness matching is removed.
- `server/src/db.ts`, `server/src/sync.ts`, `server/src/services/automation.ts`, `server/src/index.ts`: `comms_turns` table, suppression/undo integration, wiring `CommsTurns.look()` and replacing `reconcileComms` and its three gates.
- `web/` and `README.md`: updated disclosure wording and consent mark passed when picking a tidying plan in setup and Settings.
