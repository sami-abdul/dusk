## 1. Exact first look and question

- [ ] 1.1 Implement `dealtWithUpTo` and exact first-look classification in `server/src/comms/first-look.ts`
- [ ] 1.2 Implement `server/src/comms/turn-question.ts` (batching up to 12 chats, 60,000 chars, 24 messages within 30 days, 2,000 chars each, `sendable`, random border) and `server/src/comms/turn-reading.ts` (strict schema and code checks, voice-note guard, `madeUpBeside`, unsure-as-waits)
- [ ] 1.3 Create made-up test set `server/src/comms/__tests__/who-waits.json` (~60 chats in English and other languages, including prompt-injection cases) and unit tests for first look, question, and reading checks
- [ ] 1.4 Build read-only comparison command `server/src/comms/turns-compare.ts` supporting `--db`, `--cases`/`--file`, `--plan`, `--model`, `--effort`, `--most`, `--out`, `--numbers`, and `--words`, and verify on made-up chats and a synthetic database

## 2. Collector and first-look integration

- [ ] 2.1 Replace operator/teammate word-likeness matching in `classifyConversation` and `openMessages` with the exact first look, keeping `openQuestions` for the turned "Waiting on them" side
- [ ] 2.2 Update existing collector tests to match the exact first look and move multi-topic cases into `who-waits.json`

## 3. Stored readings and live turn reader

- [ ] 3.1 Add `comms_turns` table and store helpers in `server/src/db.ts`, preserving readings across re-reads, respecting dismissed/archived chats, and supporting Undo for plan-resolved rows
- [ ] 3.2 Implement `CommsTurns` in `server/src/comms/turns.ts` using `PlanAtOnce` (1.5s debounce, 1-minute per-chat cooldown, skip calls/drafts/automated/dismissed/archived/hidden/older-than-30-days)
- [ ] 3.3 Trigger `CommsTurns.look()` after vault/WhatsApp sync and linked-account writes, and replace `reconcileComms`, `canLlmResolveComms` and `buildReconcileCommsEvidence` in `server/src/services/automation.ts`

## 4. Panel display and consent

- [ ] 4.1 Show the plan's `wants`, `since` and `why` in `server/src/comms/about.ts` and `server/src/comms/people.ts`
- [ ] 4.2 Update `TIDYING_DISCLOSURE` and add the consent mark for reading conversations with new messages across `packages/shared`, `server/`, `web/`, and `README.md`, restricting readings without the mark to first-look waiting chats
- [ ] 4.3 Check `server/src/linked-accounts/feed.ts` and store non-waiting linked rows if small, or record as follow-up

## 5. Verification

- [ ] 5.1 Run unit tests, type checks (`hq/types`), and GitHub checks (`hq/tests`), complete the PR review loop, and land with `hq/merge-github`
