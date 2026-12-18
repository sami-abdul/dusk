# Change: Multi-Channel Comms Collector and Direct Workstream Launcher

## Why

1. **Comms coverage is incomplete and noisy:** `Comms & Drafts` currently parses only WhatsApp and Missive files, missing Zoho Mail, Gmail, and call recording summaries that already land in the local vault `meetings/` folder. Hourly Missive snapshots also create duplicate rows for the same day and conversation.
2. **Operators cannot start new T3 workstreams from Command Inbox:** Operators can reply to existing asks, switch lanes, and reassign accounts, but launching a new T3 thread in a project (with a chosen subscription slot, model, optional worktree, and voice prompt) still requires switching back to T3 desktop.

## What Changes

- Extend `server/src/collectors/comms.ts` to collect WhatsApp, deduplicated Missive snapshots, Zoho Mail / Gmail threads (HTML-cleaned with quoted reply chains stripped), and call recording summaries (`What was said` / `Summary` sections without raw ASR transcript walls), while skipping internal draft logs, GitHub rollups, and drive audio metadata files.
- Key deduplicated vault comms by logical date-and-topic stem and prune superseded hourly snapshot rows in SQLite during sync.
- Add instant search and channel filter pills (`All`, `WhatsApp`, `Missive`, `Email`, `Calls`) with live counts to `CommsView.tsx`.
- Collect active non-excluded T3 projects from `projection_projects` into SQLite and expose `projects` in `DashboardSnapshot`.
- Add `startT3Thread` in `server/src/actions/t3-dispatch.ts` and `POST /api/threads/start` in `server/src/index.ts` with strict identifier validation, git-ref validation, exclusion enforcement, and audit logging.
- Add `NewWorkstreamModal.tsx` (with project picker, subscription slot picker, provider-aware model selector, optional worktree/branch fields, and local voice dictation) reachable from `WorkstreamsView` and `CommandPalette`.

## Impact

- Affected specs: `command-inbox`
- Affected server code: `server/src/types.ts`, `server/src/collectors/comms.ts`, `server/src/collectors/t3.ts`, `server/src/actions/t3-dispatch.ts`, `server/src/db.ts`, `server/src/sync.ts`, `server/src/index.ts`
- Affected web code: `web/src/lib/types.ts`, `web/src/lib/api.ts`, `web/src/components/CommsView.tsx`, `web/src/components/NewWorkstreamModal.tsx`, `web/src/components/WorkstreamsView.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/App.tsx`
