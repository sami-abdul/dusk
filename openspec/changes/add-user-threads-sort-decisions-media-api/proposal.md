# Change: User-Opened T3 Threads, Deadline Sorting, Granular Per-Decision Dispatch, Structured Comms, Safe Media API, and Clean Health Alerts

## Why
Operator feedback identified five backend truth gaps that directly break daily triage trust:
1. Agent-spawned and scheduled root T3 threads (`createdBy != 'user'`, `thread:project:*`) pollute the inbox and workstreams alongside operator-opened threads.
2. Multi-decision asks either fabricate `defaultAction: 'wait'` when no default was proposed or only dispatch `items[0]` on Take Default, while `upsertCard` overwrites `askCreatedAt` on every sync and breaks elapsed-time ordering.
3. Health alerts, crimson banners, and push notifications fire on subscription quota exhaustion and fleet notes that agents already manage autonomously, obscuring genuine connector faults and subscriptions requiring re-authentication.
4. Thread timeline messages truncate at 4,500 characters mid-table or mid-code-fence, and vault communications flatten structured message exchanges into a single truncated string without per-message timestamps or senders.
5. Inline screenshots, design mockups, CSV tables, and composer file attachments lack authenticated, allowlisted local media and upload endpoints.

## What Changes
- **User-opened T3 thread filter**: Restrict `collectFromT3` to root threads where `createdBy = 'user'`, `lineage.parentThreadId IS NULL`, and `thread_id NOT LIKE 'thread:project:%'`, and automatically close legacy open T3 cards belonging to non-user threads.
- **Granular multi-decision parser and ISO deadlines**: Upgrade `parseClosingBlock` to extract body-numbered decision items (`1. **Title:** ...` with `- **Default:** ...`), inline numbered asks, and multi-pair closing blocks; stop fabricating `defaultAction: 'wait'` (`hasDefault: false`); parse PKT and date deadlines into `deadlineAt` and `card.dueAt`; record `askMessageId`.
- **Urgent -> Due -> Elapsed ordering & first-seen preservation**: Preserve original `ask_created_at` on open cards across syncs, remove buried-turn score bonuses, and rank open cards strictly by urgent status, earliest due deadline, and longest elapsed wait time.
- **Per-decision dispatch endpoint (`POST /api/cards/:id/decide`)**: Accept per-item choices (`default`, `override`, `hold`, `done`), note, attachments, and optional `min`/`max` lane directive; enforce irreversible, `auth_grant`, and `outbound_draft` safety gates; echo exact accepted defaults verbatim; support partial resolution while keeping held or pending items open.
- **Clean Health signal (connector faults and re-auth only)**: Restrict actionable `broken` health checks, `connector_alert` cards, and `counts.healthIssues` strictly to faulty connectors (including immediate auth failures on Linear/Plane and broken vault/T3 connectors) and subscriptions requiring re-authentication (`signed_out` or broken login check). Downgrade quota/usage/routing/fleet checks so they never alert, never raise inbox cards, and never increment the Health badge.
- **Structured comms messages & full-table badge counts**: Persist structured `messages` arrays (up to 40 turns with sender, operator flag, timestamp, and text) on `CommsItem`, and compute full-table `counts.commsActionableByWorkspace` and `counts.healthIssues` in `DashboardSnapshot`.
- **Safe local media, uploads, and untruncated thread messages**: Raise timeline message preview limit to 24,000 characters with a `truncated` flag and `GET /api/threads/:threadId/messages/:messageId` for full text; add `POST /api/uploads` (15 MB limit, allowlisted extensions, 14-day pruning); add `GET /api/media` and `GET /api/media/text` with strict `realpath` root allowlisting, sensitive segment/exclusion blocking, extension-derived MIME types, `nosniff`, and sandboxed SVG CSP.

## Impact
- Affected specs: `command-inbox`
- Affected code: `server/src/types.ts`, `web/src/lib/types.ts`, `server/src/config.ts`, `server/src/collectors/t3.ts`, `server/src/collectors/health.ts`, `server/src/collectors/comms.ts`, `server/src/services/preferences.ts`, `server/src/db.ts`, `server/src/sync.ts`, `server/src/index.ts`, `server/src/__tests__/core.test.ts`
