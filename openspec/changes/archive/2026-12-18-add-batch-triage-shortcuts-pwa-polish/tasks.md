## Tasks

- [x] Add `kv_meta` persistence for `last_synced_at`, `normalizeCommsChannel`, and transactional `batchUpdateCardStatus` / `restoreCardStates` in `server/src/db.ts`, `server/src/sync.ts`, and `server/src/collectors/t3.ts`
- [x] Add `POST /api/cards/batch-status` and `POST /api/cards/batch-restore` endpoints in `server/src/index.ts` and client helpers in `web/src/lib/api.ts`
- [x] Add multi-select batch triage bar, same-thread filter pill, `Auth` filter pill, and `InlineMarkdown` queue previews in `web/src/components/InboxView.tsx`
- [x] Add lazy-loaded `ShortcutsModal` (`?`) and global `1-4` view-switching shortcuts in `web/src/components/ShortcutsModal.tsx` and `web/src/App.tsx`
- [x] Add PWA icons (`icon.svg`, `icon-192.png`, `icon-512.png`), update `manifest.json` + `web/index.html`, and sync `<meta name="theme-color">` with light/dark mode
- [x] Add Vitest coverage for batch triage, `kv_meta` persistence, and channel normalization, extend `scripts/e2e-smoke.mjs` for batch triage and shortcuts modal, run full validation + `max`-lane `review-loop`
