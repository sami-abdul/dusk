## 1. Server matcher and shared draft lifecycle

- [ ] 1.1 Implement `findCommsForMessage`, `findDraftForMessage`, `readDraftId`, `syncBroughtDrafts`, and `attachMessageLinks` in `server/src/comms/message-for-person.ts`
- [ ] 1.2 Extend `holdsDraft` in `server/src/collectors/thread-drafts.ts` so `draft_read_` drafts verify against their source message text (including quote blocks)
- [ ] 1.3 Guard `draft_read_` rows in `retireSupersededThreadDrafts`, extend `moveDraftsWithCards`, and add `settleBroughtDraftOnCards` in `server/src/db.ts`
- [ ] 1.4 Wire `syncBroughtDrafts` and read-only `attachMessageLinks` in `server/src/sync.ts`
- [ ] 1.5 Approve linked Comms drafts on `/api/cards/:id/decide` (`sent: true`) and call `settleBroughtDraftOnCards` on `/api/comms/:id/confirm` in `server/src/index.ts`

## 2. Page deduplication

- [ ] 2.1 Include open cards' brought `draftId`s in `draftsInNeedsYou` and exclude them from `draftsOfCard` in `web/src/lib/comms-people.ts`
- [ ] 2.2 Prevent duplicate draft boxes on `CardDetail.tsx` and allow `listsDecisions` when an `outbound_draft` card carries a reading with a brought message

## 3. Tests and verification

- [ ] 3.1 Unit and integration tests in `server/src/__tests__/message-to-person.test.ts` covering `commsId` matching (exact, unique first name, ambiguous, channel mismatch, archived), `draftId` deduplication with `DRAFT_BLOCK`, quote-block `draft_read_` creation/confirmation/retirement, card `/decide` approving Comms draft, and Comms `/confirm` settling single-item and multi-item cards
- [ ] 3.2 Web tests in `web/src/lib/__tests__/comms-people.test.ts` and `web/src/components/inbox/__tests__/linked-card.test.tsx` verifying single display and Comms tab deduplication
- [ ] 3.3 Run types, nearest tests, `openspec validate message-to-person-in-comms --strict`, and `dusk/tests`
