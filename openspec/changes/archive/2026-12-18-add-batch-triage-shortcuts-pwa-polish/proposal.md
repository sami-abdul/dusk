# Change: Batch Triage, Keyboard Shortcuts Guide, Live Data Polish, and PWA Icons

## Why
Live usage with 60+ open cards surfaced four immediate points of operator friction:
1. Clearing or snoozing multiple older asks (especially multiple cards from the same active HQ thread) requires clicking one card at a time.
2. Queue list previews display raw backtick markdown (such as inline code) instead of clean formatted text, and auth-grant asks share the Alerts pill.
3. Server restarts reset `syncedAt` in memory to `1970-01-01` until the first 15-second sync completes, and T3 outbound drafts with lowercase channels (such as `email`) show inconsistent channel casing in `CommsView`.
4. Power-user keyboard shortcuts lack an in-app `?` reference modal, global `1-4` view switching is missing, and `manifest.json` lacks proper home-screen icons and dark-mode `theme-color` synchronization.

## What Changes
- **Atomic Batch Card Triage (`POST /api/cards/batch-status` and `POST /api/cards/batch-restore`):** Transactional SQLite batch status updates (`done`, `snoozed`, `hidden`, `open`) returning exact prior card states for 1-click Undo, plus multi-select mode and same-thread quick filtering in `InboxView`.
- **Persisted `last_synced_at` & Normalized Comms Channels:** Add `kv_meta` in `Store` so restarts preserve the real last sync timestamp, and normalize comms channels (`Email`, `WhatsApp`, `Missive`, `Calls`) on ingest and migration.
- **Queue Clarity & Shortcuts Guide:** Render `InlineMarkdown` in queue card previews, separate `Auth` and `Alerts` filter pills, add global `1-4` view shortcuts and a lazy-loaded `?` `ShortcutsModal`.
- **PWA Home-Screen Polish:** Add vector and PNG PWA icons (`icon.svg`, `icon-192.png`, `icon-512.png`), wire `manifest.json` + `apple-touch-icon`, and keep `<meta name="theme-color">` synchronized with light and dark themes.

## Impact
- Affected specs: `command-inbox`
- Affected code: `server/src/db.ts`, `server/src/sync.ts`, `server/src/collectors/t3.ts`, `server/src/index.ts`, `web/src/lib/api.ts`, `web/src/components/InboxView.tsx`, `web/src/components/ShortcutsModal.tsx`, `web/src/App.tsx`, `web/public/*`, `web/index.html`, `server/src/__tests__/core.test.ts`, `scripts/e2e-smoke.mjs`
