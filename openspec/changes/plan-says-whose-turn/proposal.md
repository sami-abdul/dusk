## Why

Comms decides whose turn a conversation is by matching words between an older question and a later answer. When the person answers in other words, the older question stays open for good. When somebody writes a report, an apology or a note that needs nothing, it still lands under "Waiting on you".

Background tidying already asks a plan to clear answered chats, but three word gates keep the plan from seeing most of them: any question mark (even inside a link), common words like "need" or "share", a photo, or a long message. And it only runs hours later, and can only clear conversations that were answered, never reports or apologies.

## What Changes

This first change is strictly **clear-only**: it reads only conversations that already wait on the operator (covered by the existing tidying disclosure, with no new consent step) and clears those that are surely answered or only a note. Putting non-waiting chats back onto "Waiting on you" and deferred follow-up dates are deferred to a follow-up change.

- **Exact first look.** A conversation's first look rests on facts alone: the last message or reaction of the person's own settles everything up to it, an internal comment does not settle an external message, a teammate's public answer after a prior external request in a shared inbox settles it, and scoped self-withdrawals remove only matching requests. Only what others wrote after that place counts as waiting, with the existing filters for machines, closing thanks and words for somebody else.
- **The plan clears waiting chats.** Within seconds of new waiting messages arriving, the plan picked for tidying reads batches of currently waiting conversations (up to 12 chats and 60,000 characters per question) through `PlanAtOnce`. Before deciding whether anything waits, the plan checks `youAuthors` against Dusk's known own names (`comms/me.ts`) on non-authoritative logs while keeping tool and user identity choices authoritative. For emails, locally computed `recipientRole` (`to` vs `cc`) is passed without addresses so copy-only emails can be recognized.
- **Strict safety checks.** Message text goes out as data only, with links, keys, phone numbers, JIDs and email addresses redacted, separated by random borders. Code checks every ID, message number, length, prompt size, and output identifiers. Unread voice notes and WhatsApp media, cut/truncated open evidence, solitary unanswered direct questions, and `unsure` verdicts never clear a waiting chat. Multi-chat batch clears of open direct questions are rechecked in an isolated single-chat call. A reading never sends anything, never overrides a dismissal, archive, source-settled linked row, or pending outgoing reply, and never clears more than what it read.
- **Stored readings and Undo.** Readings are kept per chat and content hash in `comms_turns`. When the plan clears a chat, Recent activity records the reason with Undo (keeping recent undoable targets in the snapshot even past the 80-row limit), and Undoing stops those exact messages from being cleared again. Deselecting or disconnecting WhatsApp deletes associated readings and identifying activity entries.
- **Panel display.** The person's status line shows what they want (counted from `since`) on a waiting chat and shows the plan's reason when cleared by the plan, hashing original stored rows before stripping Slack marks.
- **Comparison script and made-up cases.** A read-only command compares stored state, exact first look and the plan on a read-only database copy (enforcing hidden groups, clear-only eligibility and saved tidying permission) or on a made-up clear-only dataset, with a `--numbers` mode that prints counts only and rejects conflicting flags.

## Capabilities

### New Capabilities
- `plan-says-whose-turn`: exact first-look turn rules, immediate clear-only plan readings for waiting Comms conversations, stored turn readings with Undo, panel wording, local email recipient role, and read-only comparison command.

### Modified Capabilities

## Impact

- `packages/shared`: optional local `recipientRole?: 'to' | 'cc'` on `CommsMessage` (no disclosure or onboarding consent changes).
- `server/src/comms/`: `first-look.ts`, `turn-question.ts`, `turn-reading.ts`, `turns.ts`, `turns-compare.ts`, updates to `about.ts`, `people.ts`, and `summaries.ts`, plus made-up set `server/src/comms/__tests__/who-waits.json`.
- `server/src/collectors/comms.ts`, `server/src/linked-accounts/`: exact first look, scoped self-withdrawals, and local email `recipientRole` computation for vault email, Missive, and Outlook.
- `server/src/db.ts`, `server/src/sync.ts`, `server/src/services/automation.ts`, `server/src/index.ts`: `comms_turns` table, clear-only persistence, Undo and WhatsApp withdrawal cleanup, `listWhatsAppReactionWatch` waiting-first ordering, wiring `CommsTurns.look()` and replacing `reconcileComms`.
- `web/`: Recent activity Undo button for `comms_turn_cleared`.
