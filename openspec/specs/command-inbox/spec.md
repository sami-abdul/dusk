# command-inbox Specification

## Purpose
Command Inbox is a local-first decision inbox for one operator who runs many AI agent threads. It gathers every unresolved ask from T3 threads, connector and sign-in faults, outbound drafts awaiting approval, due tracker items, and people waiting for a reply into one ranked queue, lets the operator answer each decision and reply to the owning thread without leaving the page, and never sends a message to an external person without explicit human confirmation.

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
- **WHEN** the operator activates `Approve default` on an open decision card bound to a T3 thread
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
The decision workspace SHALL render card bodies, thread messages, and comms content as safe formatted Markdown without raw HTML injection, SHALL show the recent timestamped T3 thread inline as chat bubbles with the ask message always expanded and scrolled into view, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens a T3 card whose ask was followed by later agent or webhook turns
- **THEN** Command Inbox displays the recent timestamped operator and agent turns as chat bubbles in thread order with the ask bubble expanded and scrolled into view

#### Scenario: Operator opens a card and reads the ask without extra clicks
- **WHEN** an operator selects an open T3 card whose ask is longer than one screen
- **THEN** the full ask renders in an expanded bubble with its closing `NEEDS YOU` block removed, earlier turns appear above it with senders and times, and no "Expand full message" control or "Ask message / Thread timeline" tab is shown

### Requirement: Multi-Channel Vault Communications with Snapshot Deduplication
The vault communications collector SHALL ingest recent WhatsApp, Missive, Email (Zoho Mail and Gmail), and Call summary files from the configured vault meetings directory, SHALL identify each item by conversation (one WhatsApp chat across daily logs, one Missive conversation across dated snapshots, one email thread per feed and normalized subject) so only the newest snapshot appears per conversation, SHALL prune stored rows superseded by that identity, SHALL strip HTML tags and quoted reply chains from email bodies, SHALL extract summary sections without raw transcript walls from call recordings, and SHALL skip internal draft files, GitHub rollups, and audio metadata notes.

#### Scenario: Hourly Missive snapshots collapse to one fresh item
- **WHEN** multiple hourly Missive snapshot files exist for the same date and conversation
- **THEN** only the newest snapshot is stored and displayed under `Comms`
- **AND** superseded hourly snapshot rows from earlier syncs are pruned

#### Scenario: One conversation snapshotted on two days stays one row
- **WHEN** the same WhatsApp chat, Missive conversation, or email thread has files dated on two different days
- **THEN** `collectVaultComms` returns one item for it built from the newest file
- **AND** a stored row from the older day is pruned on the next sync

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
The web production build SHALL split vendor chunks and lazy-load secondary views, dialogs, and heavy artifact renderers so no emitted JavaScript chunk exceeds 500 kB, and the repository SHALL include a repeatable headless browser smoke test (`pnpm test:ui`) verifying core desktop and mobile flows against synthetic in-memory fixtures with zero console or page errors.

#### Scenario: Automated UI smoke test validates core views and mobile navigation
- **WHEN** `pnpm test:ui` runs against the built frontend and an isolated in-memory server
- **THEN** headless Chrome verifies the light default theme and dark toggle, Inbox tab persistence, workspace filtering with the strict Comms badge, the always-expanded ask and always-visible composer, per-decision sending through `POST /api/cards/:id/decide`, rich tables, CSV, image lightbox and sandboxed HTML preview, Comms chat bubbles, Activity drawer, Command Palette, Workstreams and the New Workstream modal, Health, batch select with Undo, the shortcuts guide, and mobile `390x844` drill-in with zero horizontal overflow and zero console or page errors

### Requirement: Atomic Batch Card Triage with Undo
The Inbox SHALL support selecting multiple visible cards and applying local status transitions (`done`, `snoozed`, `hidden`, `open`) in a single atomic transaction without dispatching external messages or T3 replies, returning previous card states so the operator can undo the entire batch in one click.

#### Scenario: Operator batch-completes selected cards and restores them via Undo
- **WHEN** the operator selects multiple open cards in `InboxView`, marks them done, and clicks Undo on the confirmation toast
- **THEN** `POST /api/cards/batch-status` updates all selected cards transactionally, records a single audit entry, and `POST /api/cards/batch-restore` restores every card to its exact prior status and snooze timestamp

### Requirement: Persisted Sync Metadata, Normalized Comms Channels, Shortcuts Guide, and PWA Icons
The backend SHALL persist the last completed sync timestamp across restarts and normalize comms channel labels consistently (`Email`, `WhatsApp`, `Missive`, `Calls`), while the frontend SHALL render formatted inline markdown in queue previews, provide a `?` keyboard shortcuts guide and `1-4` view navigation that yields the digit keys to the decision list while the open card has two or more pending decisions, and ship installable PWA icons with theme-synchronized `theme-color` metadata.

#### Scenario: Operator opens keyboard shortcuts guide and switches views cleanly
- **WHEN** the operator presses `?` outside text inputs
- **THEN** Command Inbox opens the keyboard shortcuts guide listing navigation, triage, decision, composer, voice, and view-switching shortcuts, and closes cleanly on Escape

### Requirement: Operator-Opened T3 Thread Scope
The system SHALL include all unsettled operator-created root threads subject to archive, deletion, title, lineage and scheduled thread exclusions. It SHALL close cached non-user asks when T3 confirms their origin. A settled override or settlement newer than any reopening SHALL hide the thread, its asks and native requests.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent creates a thread or a scheduled task starts one
- **THEN** neither view includes it and a successful lookup closes its legacy asks

#### Scenario: Settlement between syncs
- **WHEN** T3 confirms settlement for a cached thread
- **THEN** its workstream disappears and its outstanding asks close with reason `settled_in_t3`

#### Scenario: Completed turn
- **WHEN** a turn ends with RUNNING text but has no unfinished running or starting run
- **THEN** the thread stays in All, leaves Running and appears in Blocked on you if it has open asks

### Requirement: Granular Multi-Decision Parsing, Real Defaults, and Per-Decision Dispatch
The T3 collector SHALL extract individual decision items with exact `ask`, `defaultAction`, `hasDefault`, `reversible`, `deadlinePkt`, and ISO `deadlineAt` values from closing blocks and numbered body decision lists without fabricating a fake `'wait'` default when none was proposed, and `POST /api/cards/:id/decide` SHALL allow choosing `default`, `approve`, `override`, `hold`, or `done` per item with server-side safety enforcement, verbatim reply composition, optional lane directive, and attachment paths.

#### Scenario: Multi-decision ask with mixed defaults allows per-item choice and blocks unsafe defaults
- **WHEN** an open card has item 1 with a reversible default and item 2 with no default (`hasDefault: false`)
- **THEN** `POST /api/cards/:id/decide` rejects `choice: "default"` on item 2 with HTTP `400`
- **AND** accepts `{ index: 0, choice: "default" }` plus `{ index: 1, choice: "override", overrideText: "..." }` while echoing item 1's exact default verbatim to the owning T3 thread

### Requirement: Urgent, Due, and Elapsed Queue Ordering
Open cards SHALL preserve first-seen ask time and display a deadline, Now or No deadline. Needs You SHALL sort by earliest deadline, followed by immediate and urgent undated requests, then other requests by priority and longest wait. Urgent cards SHALL retain their visual styling.

#### Scenario: Urgent and soonest-due open cards surface ahead of undated asks
- **WHEN** a normal card has a deadline and three undated cards include one urgent ask
- **THEN** the dated card comes first, followed by the urgent ask and then the other asks in priority and wait order

#### Scenario: Competing times
- **WHEN** an ask and its default mention a start time and an explicit deadline
- **THEN** the deadline controls ordering and the badge uses the deadline clock's zone and applicable day

### Requirement: Connector-Fault and Re-Auth-Only Health Notifications
Health alerts, `connector_alert` inbox cards, Tier-1 health push notifications, and `counts.healthIssues` SHALL trigger strictly for faulty connectors (broken vault sources, stale WhatsApp bridge, broken T3/updater reader, or Linear/Plane auth failures) and subscriptions requiring re-authentication (`signed_out` or broken login check), and SHALL NEVER fire for low or exhausted subscription usage quotas, routing conditions, or routine host/fleet notes.

#### Scenario: Signed-out subscription raises an immediate re-auth Health alert
- **WHEN** a subscription reports `state: 'signed_out'`
- **THEN** a `sub-auth:<name>` broken health check and urgent `connector_alert` card are created and counted in `counts.healthIssues`

### Requirement: Structured Comms History and Full-Table Actionable Counts
Vault communications ingestion SHALL preserve up to 40 structured per-message turns (`id`, `sender`, `isOperator`, `sentAt`, `text`) in `CommsItem.messages`, `DashboardSnapshot.counts` SHALL report full-table actionable comms counts per workspace alongside `healthIssues`, where actionable means `direction = 'inbound'` and `state = 'needs_reply'`, and the snapshot SHALL include every counted comms row so the default Comms list can show exactly what the badge counts.

#### Scenario: WhatsApp and Missive logs retain per-sender bubble history
- **WHEN** `collectVaultComms` reads a multi-turn WhatsApp or Missive log
- **THEN** the resulting `CommsItem.messages` contains individual sender-attributed turns with operator flags and timestamps

#### Scenario: Badge count equals the default Comms list
- **WHEN** the store holds more comms rows than the snapshot's recent-row cap, including older inbound `needs_reply` rows
- **THEN** every inbound `needs_reply` row is present in `DashboardSnapshot.comms` and their number per workspace equals `counts.commsActionableByWorkspace`

### Requirement: Authenticated Local Media, Text Artifacts, and File Uploads
Command Inbox SHALL expose `POST /api/uploads` (allowlisted extensions, 15 MB max, 14-day retention), `GET /api/media`, `GET /api/media/text`, and `GET /api/threads/:threadId/messages/:messageId` guarded by origin, host, token, `realpath` root allowlisting, sensitive-segment and excluded-project denial, extension-derived MIME types, `nosniff`, and sandboxed SVG CSP.

#### Scenario: Path traversal and excluded directories are denied by media endpoints
- **WHEN** a request asks `/api/media` for a path outside allowlisted roots, inside `.git`/`.ssh`/`.env`, or matching an excluded title pattern
- **THEN** the server rejects the request with HTTP `403` without reading file contents

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in workspace; `Workstreams` counts `needs_you` and `failed` streams in workspace; `Comms` counts strictly inbound `needs_reply` items in workspace, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty connectors and signed-out subscriptions only.

#### Scenario: Switching workspace filters updates Needs you, Workstreams, and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you`, `Workstreams`, and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
Command Inbox SHALL group open cards under Due, Urgent and Waiting, without buried-turn counters, filters or dividers. Workstreams SHALL group threads by Blocked on you, Running, Waiting and Idle. All SHALL show idle rows by default and allow the operator to collapse them. The view SHALL omit compaction chips, quota bars and empty columns. Health SHALL focus on connector faults and authentication issues, keeping Push, Voice and Rules settings available without quota bars or tracker tables.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is signed out
- **THEN** Health shows the authenticated accounts summary without an alert banner, rail badge or quota bars

#### Scenario: Quiet workstreams
- **WHEN** an unsettled root has no recent messages or open requests
- **THEN** All still shows it with a Settle action

### Requirement: Dream Soft Visual System and Urgency Signal Meter
Command Inbox SHALL default to the Soft Light theme (`--canvas #F7F5F0`, `theme-color #F7F5F0`) and offer the Soft Velvet Charcoal dark theme (`--canvas #1A1C1F`, `theme-color #1A1C1F`) while honoring `?theme=` and a saved choice, SHALL self-host Geist Variable and Geist Mono Variable with no external font request, SHALL lay the app out as an inset shell with a fog sidebar (Search `⌘K`, 30px navigation rows, right-aligned rolling counters) around one rounded workspace container, and SHALL mark every open inbox card with a 4-bar signal meter (Urgent 4 bars in vermilion-coral with an `Urgent` badge, High or due soon 3 bars in amber, Normal 2 bars in slate-indigo, Low 1 bar in muted gray) while every text and pill color pair passes WCAG AA 4.5:1 in both themes and motion respects `prefers-reduced-motion`.

#### Scenario: Operator opens Command Inbox with no saved theme
- **WHEN** Command Inbox loads with no saved theme preference and open cards contain an urgent ask and a card due in 2 hours
- **THEN** the root element has no `.dark` class and `theme-color` is `#F7F5F0`, the urgent card shows a 4-bar meter and an `Urgent` badge, and the due-soon card shows a 3-bar amber meter with a countdown chip under the `Due` section

#### Scenario: Operator switches to the dark theme
- **WHEN** the operator activates the theme toggle
- **THEN** the root element gains `.dark`, `theme-color` becomes `#1A1C1F`, and the choice persists across reloads

#### Scenario: Token contrast is enforced by a test
- **WHEN** `pnpm test` runs
- **THEN** the contrast test reads both theme token blocks from `web/src/index.css` and fails if any registered text or pill pair is below 4.5:1

### Requirement: Fluid and Liquid Glass Component Composition
The web client SHALL build its composer, message scroller, chat entrance motion, code blocks, tables, badges, buttons, tabs, tooltips, menus, banners, and confirmations from the `@fluid` registry components installed under `web/src/components/ui/`, SHALL keep those files and every file under `web/src/components/liquid-glass/` unmodified, SHALL take motion timings from `@/lib/springs`, and SHALL NOT fetch executable code from a third-party origin at runtime.

#### Scenario: A PDF attachment does not reach a public CDN
- **WHEN** the operator attaches a PDF in the composer
- **THEN** the attachment shows a document tile, uploads through `POST /api/uploads`, and the browser makes no request to an origin other than the Command Inbox server

### Requirement: Human-Waiting Comms Attention Filter
The vault communications collector SHALL mark an inbound item `needs_reply` only when a person is waiting for the operator, and SHALL mark it `waiting` with a stored reason when the last message is the operator's (`operator_replied`), when the sender or content is automated (`automated`: `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, `postmaster`, notification, alert, billing, receipt, update, and newsletter mailboxes, known notification services, one-time codes, security and sign-in alerts, digests, calendar notices, and email or Missive bodies containing `unsubscribe`, `manage preferences`, `do not reply`, or `view in browser`), when every inbound message since the operator's last message is a short closing acknowledgment without a question (`acknowledged`), or when the item is a call summary (`call`). The server count, the web fallback count, and the default `Waiting on you` tab SHALL use the same rule: `direction = 'inbound'` and `state = 'needs_reply'`.

#### Scenario: Real client message raises the badge
- **WHEN** a client's last WhatsApp message is "Looks good, can we launch Monday?" and the operator has not replied
- **THEN** the item is `inbound` and `needs_reply` and the Comms badge for its workspace counts it once

#### Scenario: Team member comment raises the badge
- **WHEN** the newest entry in a Missive conversation is an internal comment from a teammate asking the operator a question
- **THEN** the item is `inbound` and `needs_reply`

#### Scenario: Automated mail never raises the badge
- **WHEN** an email arrives from `noreply@service.example`, from `billing@vendor.example`, with a one-time code subject, or with an `unsubscribe` footer
- **THEN** the item is stored as `waiting` with reason `automated` and the Comms badge does not count it

#### Scenario: Closing acknowledgment never raises the badge
- **WHEN** the operator's last message is followed only by "ok thanks 👍" from the contact
- **THEN** the item is stored as `waiting` with reason `acknowledged`

#### Scenario: A question before the thanks still needs a reply
- **WHEN** the operator's last message is followed by "Can you also add the export?" and then "thanks"
- **THEN** the item stays `needs_reply`

#### Scenario: Calls and operator-last conversations never raise the badge
- **WHEN** an item is a call summary, or the operator sent the last message
- **THEN** the item is `waiting` and is not counted

#### Scenario: Default Comms tab matches the badge
- **WHEN** the operator opens Comms
- **THEN** the `Waiting on you` tab is selected and lists exactly the items the Comms rail badge counts for the active workspace filter

### Requirement: Three-Row Decision Canvas with Always-Expanded Ask
The Inbox detail SHALL be a non-overlapping column of a 48px header carrying the `Done`, `Snooze`, `Priority`, and `Hide` action group, a scrolling thread, and a docked decision matrix and composer, SHALL render the ask message identified by `card.askMessageId` (falling back to the ask timestamp, then to the card body) fully expanded at column width with a soft urgency border, and SHALL NOT use a floating action dock, an "Ask message / Thread timeline" tab pair, an "Expand full message" control, or a hidden "Write reply" button.

#### Scenario: Composer is visible without a click
- **WHEN** the operator selects an open card
- **THEN** the composer is rendered below the thread without being focused, `J` and `K` still move between cards, and `R` or `/` focuses the composer

#### Scenario: Thread cannot be read
- **WHEN** the T3 thread messages request fails for the selected card
- **THEN** the card body renders as the expanded ask and the decision matrix and composer stay usable

### Requirement: Per-Decision Matrix with Persisted Drafts
For an open card with decision items the Inbox SHALL show one row per item with the exact ask and the exact proposed default (`Agent will: ...`, `Agent will, once you approve: ...` for an irreversible default, or `No default. Agent waits.`), SHALL offer per row only the choices the server accepts (`Use default` or `Approve`, `Override` with inline text, `Hold`, and `Done on my side` on `auth_grant` cards), SHALL offer `Take all defaults` only when every pending item is reversible with a default and `Use N safe defaults` on mixed cards without sending, SHALL keep the draft in `sessionStorage` under `ci.draft.<cardId>`, SHALL preview the exact outgoing reply, and SHALL send through `POST /api/cards/:id/decide` with `expectedAskMessageId` on every call and `expectedDefaultAction` on every `default` and `approve` choice.

#### Scenario: Mixed card sends one default and one override
- **WHEN** a card has item 1 with a reversible default and item 2 with no default, and the operator chooses `Use default` on item 1 and types an override on item 2
- **THEN** one `POST /api/cards/:id/decide` request carries `{ index: 0, choice: "default", expectedDefaultAction }` and `{ index: 1, choice: "override", overrideText }` with `expectedAskMessageId`

#### Scenario: Irreversible default needs explicit approval
- **WHEN** an item has a default that cannot be undone
- **THEN** the row offers `Approve` instead of `Use default`, the bulk `Take all defaults` control is not shown, and `Use N safe defaults` leaves that row unselected

#### Scenario: Draft survives leaving the card
- **WHEN** the operator selects choices on a card, opens another card, and returns
- **THEN** the earlier choices, override text, and note are restored from `sessionStorage`

#### Scenario: Keyboard triage on a multi-decision card
- **WHEN** an open card has two or more pending decisions and focus is outside text fields
- **THEN** `1`-`9` focus a row, `D`, `O`, and `H` set the focused row, `⇧D` selects every safe default without sending, and `⌘↵` sends

### Requirement: T3-Style Prompt Composer
The reply composer SHALL be built on `@fluid/input-message`, SHALL send on `Enter` with an IME composition guard, add a line on `Shift+Enter`, send on `⌘↵` or `Ctrl+↵` from any field of the card, and recall earlier replies on `↑`, SHALL accept files by picker, drag and drop, and clipboard paste and upload them through `POST /api/uploads` with thumbnails and remove controls while blocking send during an upload, SHALL offer click-to-record voice with a live level meter, elapsed time, and cancel plus hold-`Space` push-to-talk that inserts the transcript at the caret without sending, SHALL apply a model change through `POST /api/threads/:threadId/configure` with Undo and carry a lane change in the reply's `lane` field, and SHALL on a dispatch timeout check the thread for the sent text before offering a retry.

#### Scenario: Pasted screenshot is attached and sent
- **WHEN** the operator pastes an image into the composer and presses `Enter` after the upload finishes
- **THEN** the reply request carries the uploaded file path in `attachments` and the tile is cleared after a successful send

#### Scenario: Send waits for uploads
- **WHEN** an upload is still in flight and the operator presses `Enter`
- **THEN** no reply request is made and the composer states that an upload is still running

#### Scenario: Dispatch timeout is verified before retry
- **WHEN** a reply request returns HTTP `504`
- **THEN** the draft is kept, the thread is refetched, and the composer reports the reply as sent if the text is found or offers `Check again` and `Retry` if it is not

#### Scenario: Outbound draft keeps the human confirm gate
- **WHEN** the selected card is an `outbound_draft`
- **THEN** a `Copy for <channel>` control and a slide-to-confirm control sit above the composer and nothing is transmitted to the external contact by Command Inbox

### Requirement: Rich Artifact Rendering
Card, thread, and comms content SHALL render through `react-markdown` with GitHub-flavored Markdown and without raw HTML passthrough: tables in `@fluid/table` with a sticky header, right-aligned numeric columns, horizontal scroll, and copy as CSV or Markdown; fenced `csv` and `tsv` blocks and local `.csv` and `.tsv` paths in a lazily loaded table with search, sort, paging, a raw view, copy, and download; Markdown images and local image paths as image cards served by `/api/media` with a lightbox supporting zoom, pan, `←`, `→`, `0`, `1`, and `Esc`; code in `@fluid/code-block` with a language label, copy, a height cap, and tinted diff lines; and HTML in `Code / Preview` tabs where the preview is an `<iframe sandbox="">` with scripts off by default, an explicit `Run scripts` switch that adds a `connect-src 'none'` policy, and `390 / 768 / Full` widths. Remote images SHALL load only after the operator clicks them.

#### Scenario: Agent sends a table, a CSV block, a screenshot path, and an HTML mockup
- **WHEN** an ask contains a GFM table, a fenced `csv` block, an absolute path to a PNG under an allowed media root, and a fenced `html` block
- **THEN** the ask shows a formatted table, a sortable CSV table, an image card that opens a lightbox and closes on `Esc`, and an HTML preview frame whose `sandbox` attribute is empty

#### Scenario: Raw HTML in a message is not executed
- **WHEN** a message contains `<script>` or an inline event handler outside a code fence
- **THEN** the markup is not inserted into the page as HTML and no script runs

### Requirement: Chat Bubble Threads for Inbox and Comms
Thread and comms history SHALL render through one shared `ChatThread`: agent or contact messages on the left with an avatar, operator messages on the right with a delivery mark, consecutive messages from one sender within five minutes grouped with tightened corner radii, sticky PKT date pills (`Today`, `Yesterday`, or a day and month), history longer than 14 lines clamped behind `Show more`, truncated messages fetched in full on demand, and the ask never clamped. `CommsView` SHALL render `CommsItem.messages` this way and SHALL show a pending outbound draft as a right-aligned dashed `Draft, not sent` bubble with inline editing and the copy and slide-to-confirm gate.

#### Scenario: Comms conversation shows who said what
- **WHEN** the operator opens a WhatsApp conversation with messages from the contact and the operator on two days
- **THEN** contact messages sit on the left, operator messages on the right, and a date pill separates the two days

#### Scenario: Pending draft is visibly unsent
- **WHEN** a conversation has a `pending_review` outbound draft
- **THEN** the draft appears as a dashed right-aligned bubble labelled `Draft, not sent` with the copy and slide-to-confirm controls and is never transmitted automatically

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

### Requirement: Settle a workstream
The system SHALL offer Settle on each row and validate the thread ID, exclusion policy and write access before dispatching the action through local T3 MCP.

#### Scenario: Settlement result
- **WHEN** an operator selects Settle
- **THEN** the row prevents repeat submission and success confirms settlement with a refreshed snapshot
- **AND** failure leaves local work intact and reports the error

### Requirement: Retired workspace recovery
The system SHALL reclassify cached open cards, workstreams, comms and tracker items with retired IDs using current workspace rules even when a source is offline.

#### Scenario: Split workspace
- **WHEN** a snapshot removes the selected workspace
- **THEN** all views switch to All and preserve drafts and valid selections

### Requirement: A packaged server trusts only its own pages

The server SHALL accept browser requests only from its own origins and its configured remote address. It SHALL accept the dev server's origins only when the dev script opts in explicitly, whatever `NODE_ENV` holds.

#### Scenario: A page on the dev port while packaged

- **WHEN** the server was started without the dev opt-in and a request carries the origin `http://127.0.0.1:8475`
- **THEN** the server answers 403 to reads, writes and the event stream, and CORS grants that origin nothing

#### Scenario: Development

- **WHEN** `pnpm dev` starts the server
- **THEN** the Vite dev server on port 8475 can call the API

### Requirement: No network bind without a token

The server SHALL refuse to start on an address other than loopback unless an access token is set.

#### Scenario: Bound to every interface with no token

- **WHEN** the host is `0.0.0.0` and `COMMAND_INBOX_API_TOKEN` is not set
- **THEN** the server does not start and names the setting to add

### Requirement: The Mac service script touches only its own job

`scripts/keep-running.sh` SHALL read which plist launchd loaded its label from before it stops a job, and SHALL refuse when that is not the plist it wrote. When launchd will not stop the job, it SHALL report a failure and keep the plist.

#### Scenario: Another job holds the label

- **WHEN** a job with the same label was loaded from another plist
- **THEN** install and uninstall leave it running and name its plist

#### Scenario: launchd refuses to stop the job

- **WHEN** uninstall runs and `launchctl bootout` fails
- **THEN** the script exits with an error and the plist stays in place
