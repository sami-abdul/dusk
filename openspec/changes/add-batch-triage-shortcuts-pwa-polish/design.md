## Context
Live production currently serves 60 open cards across two workspaces and 41 comms items. Triaging multi-ask backlog threads one card at a time is slow, while restarts briefly display stale epoch timestamps and raw backticks clutter queue summaries.

## Goals / Non-Goals
- Goals:
  - Fast, reversible batch card status transitions (`done`, `snoozed`, `hidden`, `open`) with exact prior-state Undo.
  - Same-thread queue filtering so multiple open asks from one HQ thread can be inspected or cleared together.
  - Consistent channel naming (`Email`, `WhatsApp`, `Missive`, `Calls`), persisted `last_synced_at`, formatted queue inline markdown, discoverable `?` shortcuts modal, and installable PWA icons.
- Non-Goals:
  - Batch actions NEVER dispatch external messages or T3 thread replies; they mutate local card status only.

## Decisions
- Decision: Implement `POST /api/cards/batch-status` and `POST /api/cards/batch-restore` inside `Store.runInTransaction` with a 200-card request cap.
  - Why: Guarantees all-or-nothing updates, records one clean audit entry instead of N noise rows, and lets Undo restore mixed prior states (including `snoozedUntil` and `resolutionNote`) accurately.
- Decision: Persist `last_synced_at` in a small `kv_meta` SQLite table rather than inferring from card `updated_at`.
  - Why: Cards may not change on every sync pass, so `kv_meta` accurately reflects the last completed sync even across quiet periods and service restarts.
- Decision: Keep `ShortcutsModal` lazy-loaded in its own isolated `ChunkErrorBoundary` and `Suspense`, matching the overlay architecture in `App.tsx`.

## Risks / Trade-offs
- Risk: Accidental batch completion on `outbound_draft` or `auth_grant` cards.
  - Mitigation: Batch actions only update local card status (never dispatch external comms or T3 replies) and always offer immediate 1-click Undo restoring exact prior states.
