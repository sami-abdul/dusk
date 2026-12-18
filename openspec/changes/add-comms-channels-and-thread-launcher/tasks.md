## Tasks

- [x] Extend `server/src/collectors/comms.ts` for Email (Zoho Mail / Gmail), Call summaries, and hourly snapshot deduplication
- [x] Add `pruneStaleVaultComms` and `t3_projects` persistence in `server/src/db.ts`
- [x] Query active non-excluded T3 projects and `isProjectExcludedById` in `server/src/collectors/t3.ts`
- [x] Add `startT3Thread` in `server/src/actions/t3-dispatch.ts` and `POST /api/threads/start` in `server/src/index.ts`
- [x] Add search and channel filter pills (`All`, `WhatsApp`, `Missive`, `Email`, `Calls`) to `web/src/components/CommsView.tsx`
- [x] Build `web/src/components/NewWorkstreamModal.tsx` with local voice dictation and wire into `WorkstreamsView`, `CommandPalette`, and `App`
- [x] Add unit and API tests for Email HTML stripping, Call summary extraction, hourly snapshot dedup, and `/api/threads/start` validation
- [x] Verify build, live dry run, `impeccable shot` screenshots, privacy scan, and `max`-lane `review-loop`
