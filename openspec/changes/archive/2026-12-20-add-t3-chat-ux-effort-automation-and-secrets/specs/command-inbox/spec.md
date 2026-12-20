## ADDED Requirements

### Requirement: Persistent Optimistic Chat Queue and Composer Edge Banners
The inbox detail workspace SHALL append outgoing chat replies optimistically with explicit delivery states (`queued`, `sending`, `sent`, `failed`), SHALL persist per-card outbox state across card switches with live status badges in the queue list, SHALL poll active threads after sends for fresh assistant turns, SHALL surface explicit banners above the composer when offline, disconnected, usage-limited, or signed out, and SHALL hand uncertain network or gateway timeouts to a reload-safe verification banner without blind automatic replay.

#### Scenario: Switching cards preserves in-flight delivery and failure status
- **WHEN** the operator sends a message on Card A and immediately switches to Card B while dispatch is still in flight or fails
- **THEN** Card A's queue row displays a live `Sending` or `Send failed` badge and returning to Card A shows the optimistic bubble with its live status and `Retry` or `Edit` controls

#### Scenario: Follow-up question keeps unresolved sign-in or decision card open
- **WHEN** the operator sends a follow-up question or clarification on an open `auth_grant`, `outbound_draft`, or multi-decision card
- **THEN** the message dispatches to the T3 thread with `markDone: false` and the card stays open until resolved

### Requirement: Dynamic Provider Catalog and Per-Model Effort Picker
Command Inbox SHALL expose `GET /api/providers/catalog` describing enabled T3 provider instances, short badges, accent colors, status, available models, and per-model effort options (`effort`, `reasoningEffort`, `thought_level`), SHALL provide a 3-column provider, model, and effort picker across the reply composer, workstreams configuration, new workstream launcher, and automation settings, and SHALL forward validated effort options through `t3 thread configure --option` and `t3 thread start --option`.

#### Scenario: Operator changes model and thinking effort on a thread
- **WHEN** the operator picks a provider slot, model, and effort level in the 3-column picker
- **THEN** the server validates the option against the provider catalog, runs `t3 thread configure` with `--option <id>=<value>`, updates the live snapshot, and offers an Undo toast

### Requirement: Native T3 Runtime Request Collection and Distinct Presentation
Command Inbox SHALL collect pending T3 `secret_request`, `user_input_request`, and `approval_request` turn items from user-opened non-excluded threads, SHALL recover uniquely matching public authorization URLs via sanctioned T3 inspection when masked in history, SHALL auto-resolve cards once their T3 turn item completes or cancels, and SHALL keep native T3 approvals visually and behaviorally distinct from plain chat replies when T3 requires responding inside T3 directly.

#### Scenario: Pending T3 sign-in secret request surfaces in Needs You and Workstreams
- **WHEN** an active T3 thread pauses on a pending `secret_request` with a device code and sign-in URL
- **THEN** Command Inbox displays an open Urgent card with the device code copy control, sign-in link, and T3 deep-link, marks the owning workstream blocked on the operator, and closes the card once the turn item completes in T3

### Requirement: Unified Extensible Background Automation Service and Settings
Command Inbox SHALL provide a single persisted Automation & Cleanup Settings view (`GET/PATCH /api/automation/settings`, `POST /api/automation/run`) configuring one subscription, model, effort level, and schedule interval for an extensible registry of background maintenance tasks (`reconcile_cards`, `reconcile_comms`, `triage_degraded_health`).

#### Scenario: Duplicate heartbeat asks and merged PR asks reconcile automatically
- **WHEN** `reconcile_cards` runs against a thread containing superseded duplicate heartbeat asks, refreshed identical sign-in links, or a review/merge ask for a PR whose snapshot state is `MERGED` or `CLOSED`
- **THEN** duplicate and terminal-PR asks close cleanly with audit reasons while distinct open asks, distinct accounts, and `OPEN` PRs remain open

#### Scenario: Degraded connector requiring re-authentication files a deduplicated Needs You card
- **WHEN** `triage_degraded_health` inspects a degraded or broken connector or signed-out subscription whose diagnostics indicate an authentication failure rather than a transient HTTP 429 rate limit
- **THEN** it files one deduplicated Urgent card under `Needs you` and auto-resolves that card once the connector or subscription recovers to `ok`

### Requirement: Immediate Action Feedback, Clickable Card Toasts, and Health Rail Parity
Command Inbox SHALL show immediate loading spinners and completion badges on tracker triage actions (`Tomorrow`, `Close`), header actions, decision buttons, and Comms actions, SHALL suppress redundant generic decision rows on `tracker_triage` cards when actionable tracker rows are shown, SHALL attach a clickable `Open card` jump button to card-related notification toasts alongside any `Undo` button, and SHALL keep the Health left-rail badge count and tone in 1:1 parity with all broken, signed-out, degraded, and unchecked connectors shown in the Health view.

#### Scenario: Health badge reflects degraded connectors in amber and outages in crimson
- **WHEN** three connectors are degraded or unchecked and zero connectors are broken or signed out
- **THEN** the Health left-rail badge displays `3` in amber tone matching the Health banner, and escalates to crimson whenever any connector is broken or any subscription is signed out

### Requirement: Cross-View State Persistence, Stale Guards, and Health Read Resilience
Command Inbox SHALL preserve unsent outbound draft edits, Comms revision requests, staged file uploads, and in-flight voice transcripts across card, tab, view, and workspace navigation keyed by workspace, record ID, and source version, SHALL reject stale or already-closed dispatches and missing-destination replies without falsifying delivery, SHALL scope remembered hide rules to the card's workspace, SHALL match outbound draft confirmations strictly by `(threadId, contact)` and body version, SHALL recalculate card deadlines and urgency from remaining unanswered decisions, and SHALL preserve existing unresolved health alerts when status files are unreadable, corrupt, empty, or partially populated.

#### Scenario: Unreadable or partial health status does not wipe active alerts or abort sync
- **WHEN** a connector or usage status file is corrupt, empty without positive healthy evidence, or omits optional reset timestamps
- **THEN** sync completes without SQLite binding errors and preserves existing unresolved health and sign-in alerts until a valid healthy reading arrives
