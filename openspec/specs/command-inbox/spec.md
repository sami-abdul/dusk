# command-inbox Specification

## Purpose
TBD - created by archiving change add-command-inbox-v1. Update Purpose after archive.

## Requirements

### Requirement: Anti-Burial Needs You Inbox
The system SHALL ingest unresolved human asks from T3 threads (`NEEDS YOU` closing blocks, failed runs, and auth/grant requests), connector breakages, outbound draft approvals, and due tracker items into a single priority-ranked, deduplicated inbox.

#### Scenario: Subsequent agent turn does not bury an unresolved ask
- **WHEN** an agent thread emits a `NEEDS YOU` closing block and two subsequent worker or webhook turns post into the same thread without an operator reply
- **THEN** the inbox card remains `open` in the `Needs You` queue with `buried_turns` equal to 2 and preserves the original ask and recommended default

#### Scenario: Operator reply resolves the card
- **WHEN** the operator dispatches a reply, takes the default from Command Inbox, or replies directly in T3 after the ask timestamp
- **THEN** the card transitions to `done` and leaves the active `Needs You` queue

### Requirement: Direct T3 Thread Dispatch and Account Switching
The system SHALL dispatch text replies, voice-transcribed replies, default approvals, lane switches, and provider/model changes to T3 threads using the official local `t3 thread` CLI without directly writing to T3's SQLite database.

#### Scenario: Taking a card default dispatches to the owning thread
- **WHEN** the operator activates `Take Default` on an open decision card bound to a T3 thread
- **THEN** the server invokes `t3 thread send <threadId> -` with the operator's approval message piped over stdin and records an audit entry

#### Scenario: Switching a thread subscription/model
- **WHEN** the operator selects a different subscription account and model for a thread from the Health & Subscriptions or Workstreams surface
- **THEN** the server invokes `t3 thread configure <threadId> --provider <providerId> --model <model>` and reflects the updated assignment

### Requirement: Holistic Workstreams Board
The system SHALL present active workstreams grouped by workspace isolation boundary and show three explicit counts and lists per workstream: Blocked on Me, Waiting on Others, and Running / Scheduled, together with active subscription, open pull requests, and T3 thread deep-links.

#### Scenario: Workspace filtering isolates domains
- **WHEN** the operator switches the workspace tab to a single workspace
- **THEN** only inbox cards, workstreams, comms items, and tracker rows belonging to that workspace are shown

### Requirement: Out-of-Band Connector, Host, and Subscription Health
The system SHALL monitor connector freshness, host health checks, `t3-watch` status, and subscription usage independently of T3 threads and SHALL surface broken items immediately as high-priority inbox cards.

#### Scenario: Broken connector raises an immediate alert card
- **WHEN** a monitored connector or subscription transitions to `broken`, `stale`, or `can_serve: false`
- **THEN** the health strip turns crimson for that item, an `open` alert card appears at the top of `Needs You`, and a Tier-1 Web Push notification is sent once per failure episode

### Requirement: Human-Confirm Comms and Draft Ledger
The system SHALL display recent inbound messages, pending outbound drafts, and waiting-on-external items while enforcing explicit human confirmation before marking any outbound draft approved or copied, and SHALL never send messages directly to external people unattended.

#### Scenario: Approving an outbound draft requires deliberate confirmation
- **WHEN** the operator views a pending outbound client message draft
- **THEN** the interface requires completing the slide-to-confirm control to copy/approve the draft and never transmits the message automatically to WhatsApp, Missive, or email

### Requirement: Preference and Priority Learning Loop
The system SHALL persist operator priority overrides and hide reasons as editable rules that adjust ranking and suppress matching low-signal cards on future syncs.

#### Scenario: Hiding a card with a reason suppresses similar noise
- **WHEN** the operator hides a card and enters a suppression rule reason
- **THEN** the rule is stored, future matching cards route directly to Hidden, and the operator can inspect or remove the rule from the Rules drawer

### Requirement: Local Hold-to-Talk Voice Transcription
The system SHALL transcribe browser-recorded audio locally on the host using `faster-whisper` and populate the active card's reply composer without sending audio to external cloud APIs.

#### Scenario: Voice reply populates composer for review
- **WHEN** the operator holds Space or the microphone button, speaks a reply, and releases
- **THEN** the audio is transcribed locally by `faster-whisper` and inserted into the card's reply input for review or immediate dispatch

### Requirement: Tier-1 Filtered Web Push Notifications
The system SHALL manage local VAPID Web Push subscriptions and send push notifications strictly for Tier-1 events (new unresolved human blockers, auth/grant requests, newly broken connectors/subscriptions, or urgent inbound items), never for routine agent turn completions.

#### Scenario: Routine turn completion emits no push notification
- **WHEN** a T3 thread completes a run with status `DONE` or `RUNNING` and no unresolved human blocker
- **THEN** zero push notifications are sent

### Requirement: Signal-Filtered Triage Queue
The collector SHALL suppress clause-bounded no-op closing lines (`None`, `None right now`, `No action needed`) while retaining real asks starting with those words and explicit conditional operator asks, SHALL resolve asks from prior completed `DONE` cycles across the fetched thread window without wiping unanswered sibling asks during `RUNNING` or single-card Command Inbox replies, and SHALL classify outbound messaging asks or extracted draft blocks as `outbound_draft` so they never bypass human confirmation.

#### Scenario: Long-running HQ thread completes a prior cycle with DONE
- **WHEN** an agent emits an explicit `DONE` closing block after earlier asks and a later turn opens a new ask
- **THEN** open cards from before that `DONE` closing block auto-resolve as `answered_in_t3`
- **AND** open asks emitted after `DONE` remain visible until resolved

#### Scenario: Single-card reply dispatched from Command Inbox preserves sibling asks
- **WHEN** a thread has two open asks in the current cycle and the operator replies to one ask from Command Inbox
- **THEN** only the replied card marks done and the sibling ask remains open across subsequent syncs, while direct T3 replies with the same text outside the dispatch window remain recognized

### Requirement: Inline Thread Timeline, Safe Markdown, and Editable Drafts
The decision workspace SHALL render card bodies and comms content as safe formatted Markdown without raw HTML injection, SHALL allow operators to inspect the recent timestamped T3 thread timeline inline with a visual buried-turn divider, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens the `Thread timeline` tab on a buried T3 card
- **THEN** Command Inbox displays recent timestamped operator and agent turns and marks where later turns landed after the ask

### Requirement: Multi-Channel Vault Communications with Snapshot Deduplication
The vault communications collector SHALL ingest recent WhatsApp, Missive, Email (Zoho Mail and Gmail), and Call summary files from the configured vault meetings directory, SHALL deduplicate hourly snapshot files by logical date-and-topic stem so only the newest snapshot appears per conversation, SHALL strip HTML tags and quoted reply chains from email bodies, SHALL extract summary sections without raw transcript walls from call recordings, and SHALL skip internal draft files, GitHub rollups, and audio metadata notes.

#### Scenario: Hourly Missive snapshots collapse to one fresh item
- **WHEN** multiple hourly Missive snapshot files exist for the same date and conversation
- **THEN** only the newest snapshot is stored and displayed under `Comms & Drafts`
- **AND** superseded hourly snapshot rows from earlier syncs are pruned

#### Scenario: Operator filters communications by channel and keyword
- **WHEN** an operator types a query or selects a channel filter (`WhatsApp`, `Missive`, `Email`, `Calls`) in `CommsView`
- **THEN** the communications list filters live with accurate channel counts while preserving pending outbound draft confirmation gates

### Requirement: Direct New Workstream Launcher
Command Inbox SHALL expose active non-excluded T3 projects in the live snapshot and SHALL provide an authenticated, policy-enforced `POST /api/threads/start` endpoint and modal UI (`NewWorkstreamModal`) allowing operators to start a new T3 workstream with project selection, optional provider/model override, optional git worktree/branch, and local voice dictation.

#### Scenario: Excluded project or invalid git ref is rejected
- **WHEN** a request attempts to launch a workstream against an excluded project or passes a flag-like git ref or mismatched provider/model pair
- **THEN** `POST /api/threads/start` rejects the request with HTTP `403` or `400` without spawning `t3`

### Requirement: Rich PR Diagnostics, Workstream Filtering, and Inline Peek
The T3 collector SHALL extract PR snapshot metadata (`title`, `headBranch`, `isDraft`, `checksState`, `reviewDecision`, `mergeability`, `additions`, `deletions`, `changedFiles`, `updatedAt`) for open pull requests, and `WorkstreamsView` SHALL display CI status, review/draft state, diff size, status/keyword filters, expandable inline recent thread messages, and one-click failover when a workstream's bound subscription is limited, signed out, or at or above 85% weekly quota.

#### Scenario: Failing CI and diff size surface on workstream card
- **WHEN** an open pull request attached to a T3 thread has `checksState: "failing"` and `additions`/`deletions` counts
- **THEN** `WorkstreamsView` renders a failing CI indicator, review/draft status, and `+add/-del` count next to the PR link

### Requirement: Dual Quota Bars, Batch Subscription Failover, and Tracker Rescheduling
`HealthView` SHALL render both 5-hour and 7-day quota bars when reported, SHALL show active bound workstream counts and one-click same-family batch failover for constrained slots, and SHALL provide tracker search, due-date bucket filtering (`Overdue`, `Due Today`, `Upcoming`, `No Date`), full pagination beyond 30 items, and quick rescheduling (`Tomorrow`, `+3d`, `Next Mon`, or custom `YYYY-MM-DD` date).

#### Scenario: Batch reassignment moves streams off a limited subscription slot
- **WHEN** a subscription slot is `limited` or `signed_out` with active bound workstreams and a healthy same-family slot is serving
- **THEN** `HealthView` exposes a one-click batch failover control that reassigns each bound stream to the healthiest same-family target and reports per-stream results

### Requirement: Warm Persistent Local Voice Worker
The local transcription service SHALL support a lazy persistent `faster-whisper` worker process that loads the model once per active session, matches requests by unique job ID over newline-delimited JSON, auto-recovers after crashes or 60-second job timeouts, shuts down automatically after idle inactivity, and terminates cleanly on server shutdown while preserving single-shot CLI mode and concurrency/ffmpeg safety limits.

#### Scenario: Second dictation reuses loaded model without reloading
- **WHEN** two consecutive audio dictations are sent to `VoiceService`
- **THEN** the first call lazily starts the worker and loads the model once, and the second call transcribes through the same warm worker process with substantially lower latency

### Requirement: Code-Split Frontend Bundles and Headless UI Smoke Tests
The web production build SHALL split vendor chunks and lazy-load secondary views and dialogs so no emitted JavaScript chunk exceeds 500 kB, and the repository SHALL include a repeatable headless browser smoke test (`pnpm test:ui`) verifying core desktop and mobile flows against synthetic in-memory fixtures with zero console or page errors.

#### Scenario: Automated UI smoke test validates core views and mobile navigation
- **WHEN** `pnpm test:ui` runs against the built frontend and an isolated in-memory server
- **THEN** headless Chrome verifies Inbox tab persistence, workspace filtering, Activity drawer, Command Palette, Workstreams + New Workstream modal, Comms filters, Health quota/tracker controls, dark theme toggle, and mobile `390x844` drill-in with zero console or page errors

### Requirement: Atomic Batch Card Triage with Undo
The Inbox SHALL support selecting multiple visible cards and applying local status transitions (`done`, `snoozed`, `hidden`, `open`) in a single atomic transaction without dispatching external messages or T3 replies, returning previous card states so the operator can undo the entire batch in one click.

#### Scenario: Operator batch-completes selected cards and restores them via Undo
- **WHEN** the operator selects multiple open cards in `InboxView`, marks them done, and clicks Undo on the confirmation toast
- **THEN** `POST /api/cards/batch-status` updates all selected cards transactionally, records a single audit entry, and `POST /api/cards/batch-restore` restores every card to its exact prior status and snooze timestamp

### Requirement: Persisted Sync Metadata, Normalized Comms Channels, Shortcuts Guide, and PWA Icons
The backend SHALL persist the last completed sync timestamp across restarts and normalize comms channel labels consistently (`Email`, `WhatsApp`, `Missive`, `Calls`), while the frontend SHALL render formatted inline markdown in queue previews, provide a `?` keyboard shortcuts guide and `1-4` view navigation, and ship installable PWA icons with theme-synchronized `theme-color` metadata.

#### Scenario: Operator opens keyboard shortcuts guide and switches views cleanly
- **WHEN** the operator presses `?` outside text inputs
- **THEN** Command Inbox opens the keyboard shortcuts guide listing navigation, triage, voice, and view-switching shortcuts, and closes cleanly on Escape
