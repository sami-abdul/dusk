## 1. Exact first look and question

- [x] 1.1 Implement `dealtWithUpTo` and exact first-look classification in `server/src/comms/first-look.ts` (including Missive private comment protection, prior-external-request check for `handled_by_team`, scoped self-withdrawals, and own-emoji reaction coverage)
- [x] 1.2 Implement `server/src/comms/turn-question.ts` (batching up to 12 chats and measured <= 60,000 chars, 24 messages within 30 days, 2,000 chars each, link/key and body phone/JID/email redaction, random border, `your_names`, `youAuthors`, local `recipientRole`, full-conversation voice/media and cut-evidence flags) and `server/src/comms/turn-reading.ts` (strict schema and code checks, authoritative tool/user identity, voice/media guard, incomplete-evidence guard, multi-chat batch solo recheck and solitary direct-question guard, output identifier rejection, `unsure` keeping first look without naming self)
- [x] 1.3 Create clear-only made-up test set `server/src/comms/__tests__/who-waits.json` and unit tests covering all guards and review repairs
- [x] 1.4 Build read-only comparison command `server/src/comms/turns-compare.ts` enforcing hidden groups, clear-only waiting eligibility, and saved DB permission before plan runs, rejecting conflicting `--numbers` flags, and printing counts only in `--numbers` mode

## 2. Collector and first-look integration

- [x] 2.1 Replace operator/teammate word-likeness matching in `classifyConversation` and `openMessages` with the exact first look, keeping `openQuestions` for the turned "Waiting on them" side
- [x] 2.2 Compute local email `recipientRole` (`to` vs `cc`, without storing addresses) in vault email/Missive parsing and Outlook/Missive linked readers, and update collector tests

## 3. Stored readings and clear-only live turn reader

- [x] 3.1 Add `comms_turns` table and clear-only store helpers in `server/src/db.ts`, preserving clears across re-reads, respecting dismissed/archived/source-settled/pending-outgoing rows, keeping recent undoable targets in `listComms`, cleaning up readings and activity entries on WhatsApp deselect/disconnect, and ordering `listWhatsAppReactionWatch` waiting-first
- [x] 3.2 Implement clear-only `CommsTurns` in `server/src/comms/turns.ts` using `PlanAtOnce` (1.5s debounce, 1-minute per-chat cooldown, isolated solo recheck for batch clears of direct questions, skipping non-waiting, dismissed, archived, source-settled, pending-outgoing, hidden, and >30-day chats)
- [x] 3.3 Trigger `CommsTurns.look()` after vault/WhatsApp sync and linked-account writes, and wire `reconcileComms` in `server/src/services/automation.ts`

## 4. Panel display and Undo

- [x] 4.1 Show the plan's `wants`, `since` and `why` in `server/src/comms/about.ts` and `server/src/comms/people.ts` (hashing original stored rows before stripping Slack marks)
- [x] 4.2 Add Recent activity Undo button for `comms_turn_cleared` in `web/src/components/ActivityDrawer.tsx` and `web/src/App.tsx`

## 5. Verification

- [ ] 5.1 Run unit tests, type checks (`hq/types`), and GitHub checks (`hq/tests`), complete the PR review loop and HQ real-chat trial, and land with `hq/merge-github`
