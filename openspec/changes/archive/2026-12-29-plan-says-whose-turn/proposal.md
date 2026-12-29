## Why

Comms decides whose turn a conversation is by matching words between an older question and a later answer. When the person answers in other words, the older question stays open for good. When somebody writes a report, an apology or a note that needs nothing, it still lands under "Waiting on you".

Background tidying already asks a plan to clear answered chats, but three word gates keep the plan from seeing most of them: any question mark (even inside a link), common words like "need" or "share", a photo, or a long message. And it only runs hours later, and can only clear conversations that were answered, never reports or apologies.

## What Changes

This first change is strictly **clear-only**: it keeps `main`'s conservative first-look rules intact so deferrals, partial answers, conditional approvals, own stickers, teammate replies, and compound asks never vanish without Undo, reads only conversations that already wait on the operator (covered by the existing tidying disclosure, with no new consent step), and clears those that are surely answered or only a note. Putting non-waiting chats back onto "Waiting on you", simplifying first-look rules, and deferred follow-up dates are deferred to a follow-up change.

- **Preserve `main` first-look rules + local facts.** Keep `main`'s existing `collectors/comms.ts` rules (`conversationReplies`, `countsAsUserAnswer`, teammate reply rules, per-ask compound message splitting) intact for this clear-only PR, adding local email `recipientRole` (`to` vs `cc` without addresses), own-emoji facts, and waiting-first ordering in `listWhatsAppReactionWatch`.
- **The plan clears waiting chats.** Within seconds of new waiting messages arriving, the plan picked for tidying reads batches of currently waiting conversations (up to 12 chats and 60,000 characters per question) through `PlanAtOnce`. Before deciding whether anything waits, the plan checks `youAuthors` against Dusk's known own names (`comms/me.ts`) on non-authoritative logs while keeping tool and user identity choices authoritative. For emails, locally computed `recipientRole` (`to` vs `cc`) is passed without addresses so copy-only emails can be recognized.
- **Strict safety checks.** Message text goes out as data only, with links, keys, phone numbers, JIDs and email addresses redacted, separated by random borders. Code checks every ID, message number, length, prompt size, and output identifiers. Full-history `origHasUnreactedInbound`/`origReactAt`, unread voice notes and WhatsApp media, and cut/truncated open evidence are evaluated before any early clear. Solitary unanswered direct questions (checking any direct ask in the open run with `main`'s ask phrases and exempting only explicit withdrawals), and `unsure` verdicts never clear a waiting chat. Multi-chat batch clears of open direct questions are rechecked in an isolated single-chat call. A reading never sends anything, never overrides a dismissal, archive, source-settled linked row, or pending outgoing reply, and never clears more than what it read.
- **Stored readings and Undo.** Readings are kept per chat and content hash in `comms_turns` using one shared `isTurnEligibleRow` filter across `CommsTurns`, `CommsPeople`, and `Store.applyStoredTurn`. When the plan clears a chat, Recent activity records the reason with Undo (keeping recent undoable targets in the snapshot even past the 80-row limit without breaking `listComms` covering-index queries), and Undoing stops those exact messages from being cleared again. Deselecting or disconnecting WhatsApp deletes associated readings and identifying activity entries.
- **Panel display.** The person's status line shows what they want (counted from `since`) on a waiting chat and shows the plan's reason when cleared by the plan, hashing original stored rows before stripping Slack marks.
- **Comparison script and made-up cases.** A read-only command compares stored state, first look and the plan on a read-only database copy (enforcing hidden groups, clear-only eligibility and saved tidying permission) or on a made-up clear-only dataset, with a `--numbers` mode that prints counts only and rejects conflicting flags.

## Capabilities

### New Capabilities
- `plan-says-whose-turn`: immediate clear-only plan readings for waiting Comms conversations, stored turn readings with Undo, panel wording, local email recipient role, waiting-first WhatsApp reaction watch, and read-only comparison command.

### Modified Capabilities

## Impact

- `packages/shared`: optional local `recipientRole?: 'to' | 'cc'` on `CommsMessage` (no disclosure or onboarding consent changes).
- `server/src/comms/`: `first-look.ts` helpers, `turn-question.ts`, `turn-reading.ts`, `turns.ts`, `turns-compare.ts`, updates to `about.ts`, `people.ts`, and `summaries.ts`, plus made-up set `server/src/comms/__tests__/who-waits.json`.
- `server/src/collectors/comms.ts`, `server/src/linked-accounts/`: local email `recipientRole` computation for vault email, Missive, and Outlook, and thin `firstLookOfStoredItem` wrapper around `main`'s existing rules.
- `server/src/db.ts`, `server/src/sync.ts`, `server/src/services/automation.ts`, `server/src/index.ts`: `comms_turns` table, clear-only persistence, Undo and WhatsApp withdrawal cleanup, `listWhatsAppReactionWatch` waiting-first ordering, wiring `CommsTurns.look()` and replacing `reconcileComms`.
- `web/`: Recent activity Undo button for `comms_turn_cleared`.
