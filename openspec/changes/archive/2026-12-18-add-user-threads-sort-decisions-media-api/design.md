# Technical Design: Backend Truth, Decisions API, Clean Health, Structured Comms, and Safe Media

## Context
Command Inbox sits over local T3 Code projections, vault communication logs, issue trackers, and host monitors. Before overhauling the visual design and interaction surfaces, the backend data contracts must emit accurate user-thread scope, exact per-decision proposals, stable elapsed timestamps, strict connector/re-auth health signals, structured chat histories, and safe media/upload routes.

## Decisions

### 1. Strict Operator-Opened Thread Scope
In `orchestration_v2_projection_threads`, operator-started threads satisfy:
- `json_extract(t.payload_json, '$.createdBy') = 'user'`
- `json_extract(t.payload_json, '$.parentThreadId') IS NULL`
- `json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL`
- `t.thread_id NOT LIKE 'thread:project:%'` (excludes scheduled recurring project cron runs)
- `t.thread_id NOT LIKE 'thread:delegated-task:%'` and `t.thread_id NOT LIKE 'thread:subagent:%'`
- Non-excluded and non-meta titles.

When `collectFromT3` succeeds without error, `SyncEngine` queries open/snoozed T3 card thread IDs in batches via `findNonUserThreadIds` and closes ONLY thread IDs where T3 positively reports non-user origin (`createdBy != 'user'`, parent lineage, scheduled `thread:project:*`, or excluded/meta title), avoiding pagination caps and never closing archived user threads wrongly.

### 2. Multi-Decision Extraction & Exact Defaults
Real agent responses frequently present numbered items in the body (`1. **Heading:** context` with nested `- **Default:** ...`) followed by a `NEEDS YOU` summary referencing those items, OR inline numbered asks `(1) ...; (2) ...` inside `Needs operator:`.
- `parseClosingBlock` first parses explicit `Needs operator:` / `Default:` pairs from the closing block.
- When the closing block references numbered items or only yields 1 summary item while the body before `NEEDS YOU` contains 2+ numbered sections with explicit `- **Default:**` or bold decision headings, extract those numbered decisions in order with `ask`, `context`, `defaultAction`, `hasDefault`, `reversible`, `deadlinePkt`, and `deadlineAt`.
- Never fabricate `defaultAction: 'wait'` when no default was provided: emit `hasDefault: false`, `defaultAction: ''`, `reversible: false`.
- `parseDeadlineToIso(text, anchorIso)` converts PKT times (`18:00 PKT`), weekday+time (`Saturday's 11:00 PKT`), day-month-time (`19 Dec 09:00 PKT`), and ISO dates (`2026-12-20`) to UTC ISO timestamps relative to Asia/Karachi (`UTC+5`).
- `card.dueAt` stores the earliest `deadlineAt` across items; `card.askMessageId` stores the exact `message_id` of the ask turn.

### 3. Stable Elapsed Time & Urgent -> Due -> Elapsed Ordering
- `Store.upsertCard` preserves `existing.askCreatedAt` whenever an existing card remains open (updating `ask_created_at` only on a genuinely reopened episode).
- `evaluateCardWithRules` drops the buried-turn bonus.
- SQLite `listCards` and `listSnapshotCards` order open cards by:
  1. `priority = 'urgent'` first (`0` vs `1`)
  2. Earliest non-null `due_at` ascending (`COALESCE(due_at, '9999-12-31T23:59:59Z') ASC`)
  3. Oldest `ask_created_at` ascending (longest waiting first)
  4. `id ASC` tie-breaker.

### 4. Per-Decision Dispatch (`POST /api/cards/:id/decide`)
Accepts:
```json
{
  "decisions": [
    { "index": 0, "choice": "default" | "override" | "hold" | "done", "overrideText": "..." }
  ],
  "note": "optional extra note",
  "lane": "min" | "max" | null,
  "attachments": [{ "path": "/abs/path/..." }],
  "markDone": true
}
```
- Validates every `choice === 'default'` against the server's stored `card.items[index]`: rejects HTTP `400` if `card.kind` is `outbound_draft` or `auth_grant`, or if `!item.hasDefault || !item.defaultAction || !item.reversible`.
- Requires non-empty `overrideText` when `choice === 'override'`.
- Validates any `attachments` paths reside inside `data/uploads`.
- Composes deterministic outbound text echoing exact accepted defaults verbatim, optional `${lane} lane` on line 1, optional note, and `Attached files:` list.
- Dispatches once to `t3 thread send` (when bound to a non-excluded thread), records `dispatched_replies` and structured `audit_log`.
- Marks the card `done` only when all items are resolved (`default`, `override`, or `done`) and none are `pending` or `hold` (and `markDone !== false`). Otherwise stores answered indices in `card.metadata.answeredDecisions` so the operator can finish remaining items cleanly without losing progress.

### 5. Clean Health Signal (Connectors & Re-Auth Only)
- Define `isActionableHealthIssue(check)`: true ONLY when `check.state === 'broken'` AND (`check.category === 'connector'` OR `check.id.startsWith('sub-auth:')` OR `check.id === 'wattson:logins'`).
- In `collectHealthAndUsage`:
  - Never emit `broken` or `alertCards` for quota/usage/routing/fleet checks (`units`, `t3.failed`, `t3.accounts`, `routing`, `usage`, `watch`, `t3.labels`, `t3.spent`, `t3.webhooks`, `backlog`, `wattson:stale`, `watch:t3-watch`). Cap their state at `'degraded'` so they remain informational only.
  - Emit `sub-auth:<name>` (`state: 'broken'`) + urgent `connector_alert` card whenever a subscription has `state === 'signed_out'`. Only mark `wattson:logins` `broken` when no specific `sub-auth:*` alert already covers it.
  - Keep `vault-connector:*`, `connector:whatsapp-bridge`, `wattson:updater`, and `t3:history-reader` under `category: 'connector'` so genuine connector outages alert immediately.
  - In `SyncEngine`: if Linear or Plane returns an auth/credential error (`401`/`403`/unauthorized/invalid key/expired/revoked), mark `connector:linear`/`connector:plane` `broken` and emit a `connector_alert` card; if simply not configured, mark `unknown`.
- `DashboardSnapshot.counts.healthIssues` and `counts.brokenHealth` count `isActionableHealthIssue(h)` so legacy quota noise never lights up the Health badge or top alert banner.

### 6. Structured Comms Messages & Full-Table Actionable Counts
- Add `messages_json TEXT NOT NULL DEFAULT '[]'` column to `comms_items`.
- `collectVaultComms` populates up to 40 structured `CommsMessage` entries (`id`, `sender`, `isOperator`, `sentAt`, `text`) for WhatsApp, Missive, Email, and Call logs, preserving full ISO timestamps where available.
- `Store.countActionableCommsByWorkspace()` queries the full `comms_items` table (unarchived `needs_reply` plus `pending_review` drafts whose `thread_id` does not have an open `outbound_draft` card) so snapshot row limits never undercount the Comms rail badge.

### 7. Safe Media, Text Artifacts, Uploads, and Untruncated Messages
- `POST /api/uploads`: accepts single multipart file up to 15 MB with allowlisted extensions (`png`, `jpg`, `jpeg`, `webp`, `gif`, `pdf`, `csv`, `tsv`, `txt`, `md`, `html`), writes to `data/uploads/` (`0700` dir, `0600` file) with safe randomized filename, prunes files older than 14 days, returns `{ path, name, mime, size, isImage }`.
- `GET /api/media?path=<abs>` and `GET /api/media/text?path=<abs>`:
  - Opens files TOCTOU-safely (`O_NOFOLLOW`, `fstat` on fd, `/proc/self/fd` verification on Linux) and streams/reads directly from the verified file descriptor.
  - Requires realpath containment inside narrowed default `mediaRoots` (`vaultDir/meetings`, `vaultDir/assets`, `~/.t3/userdata/attachments`, and `data/uploads`).
  - Hard-denies any hidden dot-segment inside roots (`.git`, `.ssh`, `.claude`, `.secrets`, `.env*`), sensitive basenames (`credential`, `secret`, `token`, `service-account`, `settings.local`, `id_rsa`, `workspaces.json`, `vapid.json`, `*.sqlite*`, `*.db`, `*.pem`, `*.key`), drops `.json` from text artifacts, and evaluates `excludeThreadTitlePatterns` against full path, every path segment, and attachment thread UUIDs.
  - Extension-only MIME allowlist (never sniffed), `X-Content-Type-Options: nosniff`, `Cache-Control: private, max-age=300`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` on `.svg`, 25 MB cap on binary media, 2 MB cap on `/api/media/text`.
- `getThreadTimelineMessages`: raises inline limit to 24,000 chars, returns `truncated: boolean`, supports `?before=<iso>` pagination, and adds `GET /api/threads/:threadId/messages/:messageId` for full untruncated message text.
