## 1. Shared Types & Schema Migrations
- [x] 1.1 Extend `NeedsOperatorItem`, `InboxCard`, `CommsMessage`, `CommsItem`, `ThreadMessageItem`, `RuntimeConfig`, and `DashboardSnapshot.counts` in `server/src/types.ts` and `web/src/lib/types.ts`
- [x] 1.2 Add safe SQLite migrations for `cards.due_at`, `cards.ask_message_id`, and `comms_items.messages_json` in `server/src/db.ts`

## 2. User-Only T3 Threads, Multi-Decision Extraction & Deadlines
- [x] 2.1 Restrict `collectFromT3` SQL filter to operator-opened root threads (`createdBy = 'user'`, no parent lineage, not `thread:project:%`) and return `activeUserThreadIds`
- [x] 2.2 Upgrade `parseClosingBlock` with body numbered-decision extraction, no fabricated `'wait'` defaults (`hasDefault`), and `parseDeadlineToIso`
- [x] 2.3 Populate `card.dueAt`, `card.askMessageId`, 24,000-char timeline text with `truncated` flag, `?before=` paging, and single-message full fetch
- [x] 2.4 Preserve original `ask_created_at` on open cards in `Store.upsertCard`, prune non-user-thread open cards, drop buried score bonus, and order open cards by `urgent -> due_at -> ask_created_at`

## 3. Clean Health Signal & Structured Comms
- [x] 3.1 Implement `isActionableHealthIssue` and restrict `broken` / `connector_alert` emissions in `health.ts` and `sync.ts` strictly to faulty connectors and signed-out subscriptions
- [x] 3.2 Preserve up to 40 structured `CommsMessage` entries in `comms.ts` and compute full-table `commsActionableByWorkspace` + `healthIssues` counts

## 4. Decisions, Uploads, and Safe Media Endpoints
- [x] 4.1 Implement `POST /api/cards/:id/decide` with per-item safety checks, verbatim reply composition, partial progress metadata, and audit logging
- [x] 4.2 Implement `POST /api/uploads`, `GET /api/media`, `GET /api/media/text`, and `GET /api/threads/:threadId/messages/:messageId` with strict root, segment, exclusion, MIME, and size enforcement

## 5. Verification
- [x] 5.1 Add comprehensive Vitest tests in `server/src/__tests__/core.test.ts`
- [x] 5.2 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui`, and `openspec validate add-user-threads-sort-decisions-media-api --strict`
