# command-inbox Specification

## Purpose
Dusk is a local-first decision inbox for one operator who runs many AI agent threads. It gathers every unresolved ask from T3 threads, connector and sign-in faults, outbound drafts awaiting approval, due tracker items, and people waiting for a reply into one ranked queue, lets the operator answer each decision and reply to the owning thread without leaving the page, and never sends a message to an external person without explicit human confirmation.

## Requirements

### Requirement: Anti-Burial Needs You Inbox
The system SHALL ingest unresolved human asks from T3 threads (`NEEDS YOU` closing blocks, failed runs, and auth/grant requests), connector breakages, outbound draft approvals, and due tracker items into a single priority-ranked, deduplicated inbox.

#### Scenario: Subsequent agent turn does not bury an unresolved ask
- **WHEN** an agent thread emits a `NEEDS YOU` closing block and two subsequent worker or webhook turns post into the same thread without an operator reply
- **THEN** the inbox card remains `open` in the `Needs You` queue with `buried_turns` equal to 2 and preserves the original ask and recommended default

#### Scenario: Operator reply resolves the card
- **WHEN** the operator dispatches a reply, takes the default from Dusk, or replies directly in T3 after the ask timestamp
- **THEN** the card transitions to `done` and leaves the active `Needs You` queue

### Requirement: Direct T3 Thread Dispatch and Account Switching
The system SHALL send text replies, voice-transcribed replies, default approvals, lane switches, and provider/model changes to T3 threads only through T3's own interfaces, and SHALL NOT write to T3's SQLite database. A reply to a thread of a paired machine SHALL go over the authenticated session with that machine, also when the machine is this device. When this device is not paired with itself, a reply to one of its threads SHALL go through the official local `t3 thread` command.

#### Scenario: Taking a card default dispatches to the owning thread
- **WHEN** the operator activates `Approve default` on an open decision card bound to a T3 thread
- **THEN** the server sends the operator's approval message to that thread and records an audit entry

#### Scenario: This device is not paired with itself
- **WHEN** the operator answers a card of a thread on this device, and Dusk is not paired with this device
- **THEN** the server invokes `t3 thread send <threadId> -` with the message piped over stdin

#### Scenario: Switching a thread subscription/model
- **WHEN** the operator selects a different subscription account and model in the reply box of a thread's card
- **THEN** the server invokes `t3 thread configure <threadId> --provider <providerId> --model <model>` and reflects the updated assignment

### Requirement: Out-of-Band Connector, Host, and Subscription Health
The system SHALL monitor connector freshness, host health checks, `t3-watch` status, and subscription usage independently of T3 threads, for each of these sources that the host provides, and SHALL surface broken items immediately as high-priority inbox cards. A source the host never had SHALL NOT raise a health check or an alert.

#### Scenario: Broken connector raises an immediate alert card
- **WHEN** a monitored connector or subscription transitions to `broken`, `stale`, or `can_serve: false`
- **THEN** the health strip turns crimson for that item, an `open` alert card appears at the top of `Needs You`, and a Tier-1 Web Push notification is sent once per failure episode

#### Scenario: Host without quota readings or the watch bridge
- **WHEN** the server runs on a host that has no quota readings, no `t3-watch` and no vault
- **THEN** Health shows the host's own resources and no fault for the missing sources

#### Scenario: Host without the history reader
- **WHEN** the kit's `t3-history` command is not installed on the host
- **THEN** Health shows no history-reader or runtime-request fault and no repair card appears, and once the command is installed and fails, one urgent alert is raised

#### Scenario: Tracker not configured
- **WHEN** Linear or Plane has no settings on the host
- **THEN** no Health row or warning counts it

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
The system SHALL transcribe browser-recorded audio locally on the host using `faster-whisper` and populate the active card's reply composer without sending audio to external cloud APIs. On a host where local transcription is not installed, the system SHALL turn dictation off, say so, and keep typed replies working.

#### Scenario: Voice reply populates composer for review
- **WHEN** the operator holds Space or the microphone button, speaks a reply, and releases
- **THEN** the audio is transcribed locally by `faster-whisper` and inserted into the card's reply input for review or immediate dispatch

#### Scenario: Dictation is not installed
- **WHEN** local transcription is not installed on the host
- **THEN** the microphone button is disabled and says that voice is not set up on this host, holding Space does nothing, and an audio upload is answered with 503 and the same explanation

### Requirement: Tier-1 Filtered Web Push Notifications
The system SHALL manage local VAPID Web Push subscriptions and send push notifications strictly for Tier-1 events (new unresolved human blockers, auth/grant requests, newly broken connectors/subscriptions, or urgent inbound items), never for routine agent turn completions. An ask under `RUNNING` SHALL alert as it comes only when it is a sign-in or a grant, and the alert SHALL name that one. An ask under `DONE` SHALL NOT alert as it comes. One that names a day SHALL alert on that day like any other, and the alert SHALL name it alone when others beside it name no day. Where the alert for a later day would be too late by then, it SHALL alert as it comes. An ask that an earlier version had read past without a card, or had put away because its thread had more than ten, SHALL NOT alert after the update. One of a linked machine that was away until the update SHALL alert when an earlier version would have shown it.

#### Scenario: Routine turn completion emits no push notification
- **WHEN** a T3 thread completes a run with status `DONE` or `RUNNING` and no unresolved human blocker
- **THEN** zero push notifications are sent

#### Scenario: A question while the agent goes on
- **WHEN** an agent closes with `RUNNING` and asks which of two names to take
- **THEN** its card shows with normal priority and nothing alerts

#### Scenario: A sign-in while the agent goes on
- **WHEN** an agent closes with `RUNNING`, asks which of two names to take, and below that asks the person to sign in somewhere
- **THEN** the card alerts once and the alert speaks of the sign-in, and the same request in the next report does not alert again

#### Scenario: What a report needs on a later day
- **WHEN** an agent closes with `RUNNING` on Friday, asks for a colour, and below that for the price list by Tuesday
- **THEN** nothing alerts on Friday or with the reports after it, and one alert on Tuesday at 09:00 names the price list

#### Scenario: A report for early tomorrow
- **WHEN** an agent asks under `RUNNING` at 19:00 for something by 08:00 tomorrow
- **THEN** that alerts at once, and not again

#### Scenario: A question gets urgent
- **WHEN** an agent asks something under `RUNNING` and later asks the same under `NEEDS YOU`
- **THEN** the same card alerts then

#### Scenario: The first start after an update
- **WHEN** a new version finds a question from yesterday that the version before it did not show, and a card of last night still waits for the end of the quiet hours
- **THEN** both are on the list, and only the card of last night alerts

#### Scenario: A machine that was away during the update
- **WHEN** an agent on a linked machine stopped for a question while that machine could not be reached, and it can be reached again after the update
- **THEN** the question alerts

### Requirement: Signal-Filtered Triage Queue
The collector SHALL suppress clause-bounded no-op closing lines (`None`, `None right now`, `No action needed`) while retaining real asks starting with those words and explicit conditional operator asks, SHALL resolve an ask across the fetched thread window only when it was answered or the agent's own later word settled it, never because the agent finished something else, and SHALL classify outbound messaging asks or extracted draft blocks as `outbound_draft` so they never bypass human confirmation.

#### Scenario: Long-running HQ thread completes a prior cycle with DONE
- **WHEN** asks wait in a thread, the operator types "What's left?" in T3, the agent answers DONE, and a later turn opens a new ask
- **THEN** the cards from before that DONE auto-resolve as `answered_in_t3`
- **AND** the ask from after it remains visible until resolved

#### Scenario: Single-card reply dispatched from Command Inbox preserves sibling asks
- **WHEN** a thread has two open cards, such as a question and a draft that waits, and the operator replies to one of them from Dusk
- **THEN** only the replied card marks done and the sibling ask remains open across subsequent syncs, while direct T3 replies with the same text outside the dispatch window remain recognized

### Requirement: Inline Thread Timeline, Safe Markdown, and Editable Drafts
The decision workspace SHALL render card bodies, thread messages, and comms content as safe formatted Markdown without raw HTML injection, SHALL show the recent timestamped T3 thread inline as chat bubbles with the ask message always expanded and scrolled into view, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer. It SHALL leave the closing lines out of the ask message only when the card's decisions say all of them.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens a T3 card whose ask was followed by later agent or webhook turns
- **THEN** Dusk displays the recent timestamped operator and agent turns as chat bubbles in thread order with the ask bubble expanded and scrolled into view

#### Scenario: Operator opens a card and reads the ask without extra clicks
- **WHEN** an operator selects an open T3 card whose ask is longer than one screen
- **THEN** the full ask renders in an expanded bubble, without its closing lines when the decisions below show them, earlier turns appear above it with senders and times, and no "Expand full message" control or "Ask message / Thread timeline" tab is shown

#### Scenario: A card without decisions
- **WHEN** a card shows no decisions, such as a closed one, one with a draft or one whose closing lines could not be read as questions
- **THEN** the message shows its closing lines as the agent wrote them

#### Scenario: A closing line that no decision says
- **WHEN** a card shows decisions, and one of the closing lines stands in none of them
- **THEN** the message shows all closing lines as the agent wrote them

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
"Start a new thread" in the command palette SHALL open a window that asks for the machine, the project, the plan and the first message, and starts one T3 thread on that machine. The live state SHALL name the projects a thread can start in: those that T3 lists on each connected machine that takes replies, and those of the history reader for this computer while its T3 is not in Connections, refuses the app or may only be read. Archived and excluded projects and those of a hidden workspace SHALL be left out, and no folder SHALL reach the page, also not in T3's own words about a start that failed. The machine SHALL be asked for only when more than one is known. A machine that cannot take a thread now SHALL be named with its reason, and not be offered.

The command SHALL stand in the palette while a project is listed, while a machine is in Connections, and while the window holds a text or a start whose outcome is not known. Its second line SHALL say which of these it leads to, and SHALL tell a start that is still under way from one whose outcome is not known.

An empty window SHALL begin with the project of the last start from that browser, or with the only project there is, and otherwise with none. For that the browser SHALL keep the machine and the project, and nothing the person wrote. A picked project SHALL stay with the text typed for it, also when T3 no longer lists it, and nothing SHALL start until another one is picked.

The plan SHALL be the one T3 would pick for that project until the person picks another, and the list SHALL show the plans of the picked machine alone. A title, a worktree of its own and its branches SHALL stand in a closed part. The worktree SHALL be ticked as T3 is set for that project until the person says otherwise, also after a start that T3 refused.

`POST /api/threads/start` SHALL need the same sign-in as every other write, and SHALL check the machine, the project, the title, the plan, the model, its options and the git names before anything is sent. After a start the page SHALL say on which machine it runs and offer to open it in T3. Typed text SHALL stay until T3 has confirmed the start. A start whose outcome was not known before an update SHALL still be shown as such after it.

#### Scenario: Somebody without the operator's kit
- **WHEN** a person has connected this computer, has no history reader, and opens "Start a new thread"
- **THEN** the window lists the projects of T3 on this computer, and one press starts a thread there

#### Scenario: A thread on another machine
- **WHEN** Laptop and Studio are connected and the person picks Studio, one of its projects and a plan of Studio
- **THEN** the thread starts on Studio, the notice names Studio, and its button opens the thread in T3

#### Scenario: A machine that cannot take a thread
- **WHEN** Studio is offline or can only be read
- **THEN** the window names Studio with that reason, it cannot be picked, and a text typed for it stays

#### Scenario: The only machine refuses the app
- **WHEN** Studio is the only machine, the answer to a start there got lost, and T3 on Studio ends the connection
- **THEN** the palette still has "Start a new thread", with the line that it is not known whether the last one started
- **AND** the window shows that start with its text

#### Scenario: A start that takes a while
- **WHEN** the person closes the window while T3 makes a worktree for the thread, and opens the palette
- **THEN** "Start a new thread" has the line that the last one is still starting

#### Scenario: Several projects
- **WHEN** a person who never started a thread from this browser opens the window, and T3 lists two projects
- **THEN** none is picked, and the button starts nothing until one is

#### Scenario: T3 refuses the start
- **WHEN** the person names a branch that the project does not have
- **THEN** the window says so with the name of the project and of the branch, the text stays, and no thread is left in T3

#### Scenario: The picked plan is signed out
- **WHEN** the person starts a thread with a plan that is signed out on that machine
- **THEN** the window names the plan and the machine and says that it is signed out, the text stays, and nothing is sent to T3
- **AND** the same happens when they left the plan to T3 and T3 is set to that one

#### Scenario: Excluded project or invalid git ref is rejected
- **WHEN** a request names an excluded project, a project the machine does not have, a git name that starts like a flag, or a model without its plan
- **THEN** `POST /api/threads/start` answers with HTTP `403`, `404` or `400` and nothing is sent to T3

#### Scenario: T3 does not answer
- **WHEN** a start went out and no answer came back
- **THEN** the window says that it is not known whether the thread started, keeps the text, and its button tries the same start again

### Requirement: Warm Persistent Local Voice Worker
The local transcription service SHALL support a lazy persistent `faster-whisper` worker process that loads the model once per active session, matches requests by unique job ID over newline-delimited JSON, auto-recovers after crashes or 60-second job timeouts, shuts down automatically after idle inactivity, and terminates cleanly on server shutdown while preserving single-shot CLI mode and its limits on concurrency and length.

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
- **THEN** Dusk opens the keyboard shortcuts guide listing navigation, triage, decision, composer, voice, and view-switching shortcuts, and closes cleanly on Escape

### Requirement: Operator-Opened T3 Thread Scope
The system SHALL include every unsettled thread that is the person's, subject to archive, deletion and title exclusions. A thread SHALL be the person's when they opened it in T3, when T3's own command opened it, and from their first message, form answer or approval feedback when another agent or a scheduled task opened it. Until then such a thread SHALL be included only while T3 itself waits in it for an approval or an answer. A part of another thread's work, such as a subagent, a delegated task or a fork, and the old copy of a thread that moved to another machine SHALL stay out. The system SHALL close cached asks of threads it leaves out when T3 confirms whose they are. A settled override or settlement newer than any reopening SHALL hide the thread, its asks and native requests.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent or a scheduled task opens a thread, and a run in it fails or ends with `NEEDS YOU` before the person has taken part
- **THEN** neither Needs you nor the command palette includes it, nothing alerts, and a successful lookup closes its legacy asks

#### Scenario: T3 waits in a thread that an agent opened
- **WHEN** T3 waits for an approval or an answer in a thread without a parent, whoever opened it
- **THEN** until T3 has the answer, Needs you has a card for it and the command palette lists the thread

#### Scenario: The person writes in a thread that an agent opened
- **WHEN** a person writes there, answers a T3 form or gives feedback on an approval, in T3 or in Dusk
- **THEN** its asks and failed runs count from then on as in a thread of their own, and an ask from before that comes up neither as a card nor as an alert

#### Scenario: A thread that T3's command opened
- **WHEN** somebody opens a thread with `t3 thread start`
- **THEN** its asks, its failed runs and what T3 waits for there count as in a thread the person opened in T3, because T3 does not say who typed the command

#### Scenario: A thread that moved
- **WHEN** a person moves a thread to another paired machine
- **THEN** the thread there is included, with one card for each ask, and its old copy is not

#### Scenario: Settlement between syncs
- **WHEN** T3 confirms settlement for a cached thread
- **THEN** it leaves the command palette and its outstanding asks close with reason `settled_in_t3`

#### Scenario: Completed turn
- **WHEN** a turn ends with RUNNING text but has no unfinished running or starting run
- **THEN** the command palette still lists the thread, no longer counts it as running, and counts its open asks as blocked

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
Vault communications ingestion SHALL preserve up to 40 structured per-message turns (`id`, `sender`, `isOperator`, `sentAt`, `text`) in `CommsItem.messages`, `DashboardSnapshot.counts` SHALL report full-table actionable comms counts per workspace alongside `healthIssues`, where actionable means `direction = 'inbound'` and `state = 'needs_reply'`, and the snapshot SHALL include every counted comms row so the default Comms list can show everyone the badge counts.

#### Scenario: WhatsApp and Missive logs retain per-sender bubble history
- **WHEN** `collectVaultComms` reads a multi-turn WhatsApp or Missive log
- **THEN** the resulting `CommsItem.messages` contains individual sender-attributed turns with operator flags and timestamps

#### Scenario: Badge count equals the default Comms list
- **WHEN** the store holds more comms rows than the snapshot's recent-row cap, including older inbound `needs_reply` rows
- **THEN** every inbound `needs_reply` row is present in `DashboardSnapshot.comms`, their number per workspace equals `counts.commsActionableByWorkspace`, and the badge equals the number of people in the default Comms list

### Requirement: Authenticated Local Media, Text Artifacts, and File Uploads
Dusk SHALL expose `POST /api/uploads` (allowlisted extensions, 15 MB max, 14-day retention), `GET /api/media`, `GET /api/media/text`, and `GET /api/threads/:threadId/messages/:messageId` guarded by origin, host, token, `realpath` root allowlisting, sensitive-segment and excluded-project denial, extension-derived MIME types, `nosniff`, and sandboxed SVG CSP.

#### Scenario: Path traversal and excluded directories are denied by media endpoints
- **WHEN** a request asks `/api/media` for a path outside allowlisted roots, inside `.git`/`.ssh`/`.env`, or matching an excluded title pattern
- **THEN** the server rejects the request with HTTP `403` without reading file contents

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
The system SHALL group open cards under Due, Urgent and Waiting, without buried-turn counters, filters or dividers. Workstreams SHALL show what the person works on, as the `workstreams-page` capability describes, without thread groups, thread actions, compaction chips or quota bars. Health SHALL focus on connector faults and authentication issues, keeping Push, Voice and Rules settings available without quota bars or tracker tables.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is signed out
- **THEN** Health shows the authenticated accounts summary without an alert banner, rail badge or quota bars

#### Scenario: Quiet workstreams
- **WHEN** a workstream had no news for a while and nothing in it waits on anybody
- **THEN** Workstreams folds it into the line of the quiet ones at the end of its group

#### Scenario: Workspace filtering isolates domains
- **WHEN** the operator switches the filter to a single group
- **THEN** only the cards, conversations and workstreams of that group are shown

### Requirement: Dream Soft Visual System and Urgency Signal Meter
Dusk SHALL default to the Soft Light theme (`--canvas #F7F5F0`, `theme-color #F7F5F0`) and offer the Soft Velvet Charcoal dark theme (`--canvas #1A1C1F`, `theme-color #1A1C1F`) while honoring `?theme=` and a saved choice, SHALL self-host Geist Variable and Geist Mono Variable with no external font request, SHALL lay the app out as an inset shell with a fog sidebar (Search `⌘K`, 30px navigation rows, right-aligned rolling counters) around one rounded workspace container, and SHALL mark every open inbox card with a 4-bar signal meter (Urgent 4 bars in vermilion-coral with an `Urgent` badge, High or due soon 3 bars in amber, Normal 2 bars in slate-indigo, Low 1 bar in muted gray) while every text and pill color pair passes WCAG AA 4.5:1 in both themes and motion respects `prefers-reduced-motion`.

#### Scenario: Operator opens Command Inbox with no saved theme
- **WHEN** Dusk loads with no saved theme preference and open cards contain an urgent ask and a card due in 2 hours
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
- **THEN** the attachment shows a document tile, uploads through `POST /api/uploads`, and the browser makes no request to an origin other than the Dusk server

### Requirement: Human-Waiting Comms Attention Filter
The vault communications collector SHALL mark an inbound item `needs_reply` only when a person is waiting for the operator, and SHALL mark it `waiting` with a stored reason when the last message is the operator's (`operator_replied`), when the sender or content is automated (`automated`: `noreply`, `no-reply`, `donotreply`, `mailer-daemon`, `postmaster`, notification, alert, billing, receipt, update, and newsletter mailboxes, known notification services, one-time codes, security and sign-in alerts, digests, calendar notices, and email or Missive bodies containing `unsubscribe`, `manage preferences`, `do not reply`, or `view in browser`), when every inbound message since the operator's last message is a short closing acknowledgment without a question (`acknowledged`), or when the item is a call summary (`call`). The server count, the badge, and the default `Waiting on you` tab SHALL use the same rule, `direction = 'inbound'` and `state = 'needs_reply'`, and the badge and the tab SHALL count each person once.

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
- **THEN** the `Waiting on you` tab is selected and lists exactly the people the Comms rail badge counts for the active workspace filter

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
- **THEN** a `Copy for <channel>` control and a slide-to-confirm control sit above the composer and nothing is transmitted to the external contact by Dusk

### Requirement: Rich Artifact Rendering
Card, thread, and comms content SHALL render through `react-markdown` with GitHub-flavored Markdown and without raw HTML passthrough: tables in `@fluid/table` with a sticky header, right-aligned numeric columns, horizontal scroll, and copy as CSV or Markdown; fenced `csv` and `tsv` blocks and local `.csv` and `.tsv` paths in a lazily loaded table with search, sort, paging, a raw view, copy, and download; Markdown images and local image paths as image cards served by `/api/media` with a lightbox supporting zoom, pan, `←`, `→`, `0`, `1`, and `Esc`; code in `@fluid/code-block` with a language label, copy, a height cap, and tinted diff lines; and HTML in `Code / Preview` tabs where the preview is an `<iframe sandbox="">` with scripts off by default, an explicit `Run scripts` switch that adds a `connect-src 'none'` policy, and `390 / 768 / Full` widths. Remote images SHALL load only after the operator clicks them.

#### Scenario: Agent sends a table, a CSV block, a screenshot path, and an HTML mockup
- **WHEN** an ask contains a GFM table, a fenced `csv` block, an absolute path to a PNG under an allowed media root, and a fenced `html` block
- **THEN** the ask shows a formatted table, a sortable CSV table, an image card that opens a lightbox and closes on `Esc`, and an HTML preview frame whose `sandbox` attribute is empty

#### Scenario: Raw HTML in a message is not executed
- **WHEN** a message contains `<script>` or an inline event handler outside a code fence
- **THEN** the markup is not inserted into the page as HTML and no script runs

### Requirement: Chat Bubble Threads for Inbox and Comms
Thread and comms history SHALL render through one shared `ChatThread`: agent or contact messages on the left with an avatar, operator messages on the right with a delivery mark, consecutive messages from one sender within five minutes grouped with tightened corner radii, sticky date pills in the viewer's own time zone (`Today`, `Yesterday`, or a day and month), history longer than 14 lines clamped behind `Show more`, truncated messages fetched in full on demand, and the ask never clamped. `CommsView` SHALL render `CommsItem.messages` this way and SHALL show a pending outbound draft in the composer under them, marked as not sent, with inline editing and the copy and slide-to-confirm gate.

#### Scenario: Comms conversation shows who said what
- **WHEN** the operator opens a WhatsApp conversation with messages from the contact and the operator on two days
- **THEN** contact messages sit on the left, operator messages on the right, and a date pill separates the two days

#### Scenario: Pending draft is visibly unsent
- **WHEN** a conversation has a `pending_review` outbound draft
- **THEN** the composer holds the draft marked as not sent, with the copy and slide-to-confirm controls, and it is never transmitted automatically

### Requirement: Persistent Optimistic Chat Queue and Composer Edge Banners
The inbox detail workspace SHALL append outgoing chat replies optimistically with explicit delivery states (`queued`, `sending`, `sent`, `failed`), SHALL persist per-card outbox state across card switches with live status badges in the queue list, SHALL poll active threads after sends for fresh assistant turns, SHALL surface explicit banners above the composer when offline, disconnected, usage-limited, or signed out, and SHALL hand uncertain network or gateway timeouts to a reload-safe verification banner without blind automatic replay.

#### Scenario: Switching cards preserves in-flight delivery and failure status
- **WHEN** the operator sends a message on Card A and immediately switches to Card B while dispatch is still in flight or fails
- **THEN** Card A's queue row displays a live `Sending` or `Send failed` badge and returning to Card A shows the optimistic bubble with its live status and `Retry` or `Edit` controls

#### Scenario: Follow-up question keeps unresolved sign-in or decision card open
- **WHEN** the operator sends a follow-up question or clarification on an open `auth_grant`, `outbound_draft`, or multi-decision card
- **THEN** the message dispatches to the T3 thread with `markDone: false` and the card stays open until resolved

### Requirement: Dynamic Provider Catalog and Per-Model Effort Picker
The system SHALL expose `GET /api/providers/catalog` describing enabled T3 provider instances, short badges, accent colors, status, available models, and per-model effort options (`effort`, `reasoningEffort`, `thought_level`), SHALL provide a 3-column provider, model, and effort picker across the reply composer, the new thread dialog, and automation settings, and SHALL forward validated effort options through `t3 thread configure --option` and `t3 thread start --option`.

#### Scenario: Operator changes model and thinking effort on a thread
- **WHEN** the operator picks a provider slot, model, and effort level in the 3-column picker
- **THEN** the server validates the option against the provider catalog, runs `t3 thread configure` with `--option <id>=<value>`, updates the live snapshot, and offers an Undo toast

### Requirement: Native T3 Runtime Request Collection and Distinct Presentation
Dusk SHALL collect pending T3 `secret_request`, `user_input_request`, and `approval_request` turn items from user-opened non-excluded threads, SHALL recover uniquely matching public authorization URLs via sanctioned T3 inspection when masked in history, SHALL auto-resolve cards once their T3 turn item completes or cancels, and SHALL keep native T3 approvals visually and behaviorally distinct from plain chat replies when T3 requires responding inside T3 directly.

#### Scenario: Pending T3 sign-in secret request surfaces in Needs You and Workstreams
- **WHEN** an active T3 thread pauses on a pending `secret_request` with a device code and sign-in URL
- **THEN** Dusk displays an open Urgent card with the device code copy control, sign-in link, and T3 deep-link, marks the owning workstream blocked on the operator, and closes the card once the turn item completes in T3

### Requirement: Unified Extensible Background Automation Service and Settings
The app SHALL keep one set of choices for tidying (`GET/PATCH /api/automation/settings`, `POST /api/automation/run`): one plan with its model and effort, one schedule, and one switch for each thing that tidying does (`reconcile_cards`, `reconcile_comms`, `triage_degraded_health`, `summarize_comms`). Settings SHALL show them under "General", in the words of setup.

#### Scenario: Duplicate heartbeat asks and merged PR asks reconcile automatically
- **WHEN** `reconcile_cards` runs against a thread containing superseded duplicate heartbeat asks, refreshed identical sign-in links, or a review/merge ask for a PR whose snapshot state is `MERGED` or `CLOSED`
- **THEN** duplicate and terminal-PR asks close cleanly with audit reasons while distinct open asks, distinct accounts, and `OPEN` PRs remain open

#### Scenario: Degraded connector requiring re-authentication files a deduplicated Needs You card
- **WHEN** `triage_degraded_health` inspects a degraded or broken connector or signed-out subscription whose diagnostics indicate an authentication failure rather than a transient HTTP 429 rate limit
- **THEN** it files one deduplicated Urgent card under `Needs you` and auto-resolves that card once the connector or subscription recovers to `ok`

### Requirement: Immediate Action Feedback, Clickable Card Toasts, and Health Rail Parity
Dusk SHALL show immediate loading spinners and completion badges on tracker triage actions (`Tomorrow`, `Close`), header actions, decision buttons, and Comms actions, SHALL suppress redundant generic decision rows on `tracker_triage` cards when actionable tracker rows are shown, SHALL attach a clickable `Open card` jump button to card-related notification toasts alongside any `Undo` button, and SHALL keep the Health left-rail badge count and tone in 1:1 parity with all broken, signed-out, degraded, and unchecked connectors shown in the Health view.

#### Scenario: Health badge reflects degraded connectors in amber and outages in crimson
- **WHEN** three connectors are degraded or unchecked and zero connectors are broken or signed out
- **THEN** the Health left-rail badge displays `3` in amber tone matching the Health banner, and escalates to crimson whenever any connector is broken or any subscription is signed out

### Requirement: Cross-View State Persistence, Stale Guards, and Health Read Resilience
Dusk SHALL preserve unsent outbound draft edits, Comms revision requests, staged file uploads, and in-flight voice transcripts across card, tab, view, and workspace navigation keyed by workspace, record ID, and source version, SHALL reject stale or already-closed dispatches and missing-destination replies without falsifying delivery, SHALL scope remembered hide rules to the card's workspace, SHALL match outbound draft confirmations strictly by `(threadId, contact)` and body version, SHALL recalculate card deadlines and urgency from remaining unanswered decisions, and SHALL preserve existing unresolved health alerts when status files are unreadable, corrupt, empty, or partially populated.

#### Scenario: Unreadable or partial health status does not wipe active alerts or abort sync
- **WHEN** a connector or usage status file is corrupt, empty without positive healthy evidence, or omits optional reset timestamps
- **THEN** sync completes without SQLite binding errors and preserves existing unresolved health and sign-in alerts until a valid healthy reading arrives

### Requirement: Settle a workstream
The server SHALL have an endpoint that settles a T3 thread through local T3 MCP, after it checks the thread ID, the exclusion policy and write access. The Workstreams tab lists no threads, so the operator settles a thread in T3 itself.

#### Scenario: Settlement result
- **WHEN** a client asks the server to settle a thread
- **THEN** a second request for the same thread is refused while the first one runs, and success confirms settlement with a refreshed snapshot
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

`scripts/keep-running.sh` SHALL read which plist launchd loaded its label from before it stops a job, and SHALL refuse when that is not the plist it wrote. When launchd will not stop the job, it SHALL report a failure and keep the plist. After stopping its job it SHALL wait until launchd has let the label go, and when launchd is not ready to load the job it SHALL try again for up to 30 seconds before it reports what launchd said. On macOS and Linux, `install` SHALL NOT say that Dusk runs as the service while this copy still runs in a terminal, and SHALL say how to stop that one.

#### Scenario: Another job holds the label

- **WHEN** a job with the same label was loaded from another plist
- **THEN** install and uninstall leave it running and name its plist

#### Scenario: launchd refuses to stop the job

- **WHEN** uninstall runs and `launchctl bootout` fails
- **THEN** the script exits with an error and the plist stays in place

#### Scenario: Install right after a removal

- **WHEN** install runs while launchd still answers "Input/output error" for the label it just let go
- **THEN** the script tries again until the job is loaded, and exits without an error

#### Scenario: launchd never loads the job

- **WHEN** every try for 30 seconds fails
- **THEN** the script exits with an error, repeats what launchd said, and says to run install again

#### Scenario: Install while Dusk runs in a terminal

- **WHEN** install runs while this copy runs from `pnpm start` in a terminal
- **THEN** the script says that the service starts Dusk at login, and to press Ctrl+C in that terminal so the service takes over now

### Requirement: Install from a source archive

The app SHALL install, build and open setup from a source archive without Git metadata, T3 or optional host tools. The README SHALL explain how to unpack it, check prerequisites and recognise the first screen.

#### Scenario: First launch on a clean machine

- **WHEN** a user follows the quick start with supported Node.js and pnpm in an empty folder without T3
- **THEN** the server listens on loopback and the browser opens the sample inbox

### Requirement: Unsent Text Of The New Thread Window Is Kept
Closing the new thread window SHALL keep the brief and the title a person typed, with the project, plan and branch chosen for them, and the next opening in the same workspace SHALL show them. Choices made without any text are not kept. Only starting the thread, Clear text, or emptying the fields SHALL remove them.

#### Scenario: Closed with Escape
- **WHEN** a person types a brief, presses Escape and opens the window again
- **THEN** the brief and the other choices are there

#### Scenario: Clear text
- **WHEN** a person presses Clear text in the window
- **THEN** the brief and the title are empty, and stay empty the next time the window opens

#### Scenario: The thread started
- **WHEN** a thread was started from the window
- **THEN** the next opening is empty

### Requirement: A Rule Can Be Deleted
Deleting a rule in Settings SHALL remove it. Undo after hiding a card with a rule SHALL reopen the card and remove that rule.

#### Scenario: Delete in Settings
- **WHEN** a person deletes a rule in Settings
- **THEN** the rule is gone and the cards it hid follow the rules that are left

#### Scenario: Undo of a hide
- **WHEN** a person hides a card with "Remember and hide" and presses Undo
- **THEN** the card is open again and the rule is gone

### Requirement: Due Days Are The Person's Own
A due date from a tracker SHALL count as a day in the person's own time zone: the zone saved with their quiet hours, else the zone of the server. An item SHALL be due today during that day and overdue only after it ends. A changed zone SHALL count from the next read without a restart.

#### Scenario: Evening of the due day
- **WHEN** a person in Berlin has an item due on 23 December and it is 21:00 there on 23 December
- **THEN** the item is due today and not overdue

#### Scenario: Morning ahead of the server
- **WHEN** a person in Auckland has an item due on 24 December and it is 07:00 there on 24 December
- **THEN** the item is due today

#### Scenario: The card of due items
- **WHEN** a person in New York has an item due today and it is 17:00 there
- **THEN** the card of due items is due today and not overdue

### Requirement: Dusk Restarts Itself When Asked
`POST /api/restart` SHALL close the server in order and start it again in the same process with the same command and settings, in a terminal, under launchd and under systemd alike. `GET /api/restart` SHALL give an ID that changes with every start, whether Dusk can restart itself, and the command that starts it by hand. The page SHALL say that Dusk is restarting, SHALL wait for a new ID, and SHALL keep what was on it. When Dusk cannot restart itself or does not come back, the page SHALL give the command. No message on a screen SHALL ask a person to restart Dusk without that button or that command.

#### Scenario: Started in a terminal
- **WHEN** Dusk runs from `pnpm start` and the person presses Restart Dusk
- **THEN** it comes back in the same terminal, Ctrl+C still stops it, and the page carries on where it was

#### Scenario: Run by a service manager
- **WHEN** launchd or systemd runs Dusk and the person presses Restart Dusk
- **THEN** the process ID stays, and the service manager sees no exit

#### Scenario: The start file is gone
- **WHEN** the program that runs Dusk or its start file no longer exists, or a newer build is not finished
- **THEN** nothing is closed, and the page says what to run

#### Scenario: It does not come back
- **WHEN** no new start answers within 30 seconds
- **THEN** the page gives the command, keeps looking, and carries on when Dusk answers

#### Scenario: The press never arrived
- **WHEN** the same start still answers after 30 seconds
- **THEN** the page says that Dusk is still running and nothing was closed, and offers to try again

### Requirement: A Stop Ends Dusk
When Dusk is told to stop, it SHALL close in order and end, also while the system holds a file it was opening.

#### Scenario: macOS holds a file
- **WHEN** a file open is still held and the person presses Ctrl+C
- **THEN** Dusk ends within a few seconds

### Requirement: Tools That Came After The Login Service Are Found
Dusk SHALL look for the GitHub CLI, Claude Code and Codex in the folders on its `PATH` first, and then in `~/.local/bin`, Homebrew's folders and `/usr/local/bin`. It SHALL search no other folder.

#### Scenario: The GitHub CLI came later
- **WHEN** the login service was installed in a terminal without Homebrew's folder on its `PATH`, and the person installs the GitHub CLI with Homebrew
- **THEN** Dusk finds it without a new install of the service

### Requirement: Tailscale's Mac App Answers Dusk
Dusk SHALL start Tailscale's command in a way that the Mac app takes as a command, whatever started Dusk.

#### Scenario: Dusk runs under launchd
- **WHEN** launchd started Dusk and Tailscale's command is the Mac app itself
- **THEN** the look for machines on the tailnet gets the app's answer, and the app opens no window

### Requirement: The Mac Service Says When Its Node.js Is Gone
`scripts/keep-running.sh status` SHALL say on a Mac when the Node.js the service starts with no longer exists, name its path, and give the command that installs this service again. It SHALL say whether Dusk still runs, and SHALL NOT then report the service as loaded.

#### Scenario: Node.js was updated
- **WHEN** the version of Node.js the service was installed with is removed
- **THEN** status names the missing path and the command that repairs it

### Requirement: A Mac's Memory Is Counted As macOS Counts It
On a Mac, Health SHALL show as used what Activity Monitor calls Memory Used, which leaves out the files that macOS keeps in memory and gives back when asked, and SHALL call the host degraded when macOS reports critical memory pressure. When macOS gives no such numbers, and on every other system, it SHALL use the numbers of Node.js and call the host degraded from 92 percent on. A host that is short of memory SHALL come with what the person can do.

#### Scenario: A healthy Mac with a full cache
- **WHEN** programs and the system hold 3.2 of 14 GiB, and files that were read fill most of the rest
- **THEN** Health shows 3 of 14 GB as used, and the host as healthy

#### Scenario: A Mac that swaps
- **WHEN** a program fills the memory, and macOS compresses and swaps to make room
- **THEN** Health shows the host as degraded, although less than 92 percent is in use

### Requirement: Dictation Needs One Tool And One Command
`docs/features.md`, which the README links to, SHALL set dictation up with `uv` and one command, which downloads the packages and the speech model and says when dictation is ready. Settings SHALL give the same command while dictation is not set up. Dictation SHALL need no `ffmpeg` program, SHALL work on Intel Macs, and SHALL start without a restart of Dusk.

#### Scenario: An Intel Mac, for which Homebrew has no ready programs
- **WHEN** the person installs `uv` as its maker says and runs that command
- **THEN** the page shows a microphone, and a spoken sentence arrives as text

#### Scenario: The speech model is still on its way
- **WHEN** the command is still loading the model, or was stopped while it did
- **THEN** the page shows no microphone, since a dictation would wait for the model and fail

#### Scenario: What browsers record
- **WHEN** a recording comes from Chrome, Firefox or Safari, each in its own format
- **THEN** the worker reads it itself, at most its first two minutes, and opens no address that the file names

### Requirement: Alerts Are Changed In Settings
Settings SHALL show and change when Dusk may alert the person: which kinds of card alert, and quiet hours with their start, end and on or off. A change SHALL count for the next alert without a restart, SHALL survive one, and SHALL show in every open window. It SHALL also work when setup was skipped. Changing one choice SHALL leave the others as they are. When a change cannot be saved, the row it was made in SHALL say so and why, with a button that tries again and saves everything in that row that was not saved.

#### Scenario: Quiet hours changed after setup
- **WHEN** a person sets quiet hours to 23:15 until 06:45 in Settings
- **THEN** a card that is not urgent sends no alert at 23:20 and one at 06:50
- **AND** Settings shows 23:15 and 06:45, also after a restart

#### Scenario: Setup was skipped
- **WHEN** a person skipped setup and turns off alerts for failed runs in Settings
- **THEN** a failed run sends no alert and a question still does
- **AND** quiet hours that nobody chose keep their times and their zone, and setup opened later still takes the zone of its browser

#### Scenario: A kind turned off
- **WHEN** a person turns off "Questions, approvals and sign-ins"
- **THEN** no question, approval, draft or sign-in alerts any browser

#### Scenario: A kind turned on again
- **WHEN** a person turns alerts for failed runs on after two runs failed while they were off
- **THEN** those two send no alert and the next failed run does

#### Scenario: A kind turned off and on during the quiet hours
- **WHEN** a question waits for the end of the quiet hours, and the person turns questions off and on again
- **THEN** that question alerts when the quiet hours end
- **AND** one asked while questions were off does not, also when its card shows up only after they are on again

#### Scenario: Dusk does not answer
- **WHEN** a person changes both quiet hour times and turns off alerts for failed runs while Dusk does not answer
- **THEN** both rows show what is saved, and say that the change was not saved
- **AND** once Dusk is back, "Try again" in the row of the quiet hours saves both times
- **AND** a time that the person set in another window meanwhile stays

### Requirement: Quiet Hours Follow The Clock Of Whoever Set Them
Quiet hours SHALL be kept with the time zone, by name, of the browser they were changed in, and every change of them in Settings SHALL save it. They SHALL start and end at the minute the person saved, on the clock of that zone, also after that clock changes for summer time. Hours that no person has set SHALL follow the server's own zone. Hours in a settings file, and hours an earlier version saved without a zone, SHALL keep the Pakistan times they had. Equal start and end times SHALL mean no quiet hours, and Settings SHALL say so.

#### Scenario: Half past
- **WHEN** quiet hours are 22:30 until 07:15
- **THEN** a card alerts at 22:29 and at 07:15, and not at 22:30 or 07:14

#### Scenario: A person far from the server
- **WHEN** a person in New York or in Kolkata sets quiet hours of 22:00 until 07:00 in their browser, on a server that runs elsewhere
- **THEN** alerts stay silent from 22:00 until 07:00 on that person's own clock

#### Scenario: The night the clocks change
- **WHEN** the clock in New York goes forward or back during the night
- **THEN** the quiet hours still end at 07:00 on that clock

#### Scenario: Another zone
- **WHEN** a person in London opens Settings and the quiet hours were saved in Berlin
- **THEN** Settings says the times are Berlin times, and one press makes them London times
- **AND** it says so too where both clocks show the same time only for a part of the year

### Requirement: Every Ask Alerts
An ask SHALL alert because a person has to answer it, whatever words are in it and whatever kind of card it became, on this computer and on a linked one. The kinds the person turned off, quiet hours and the rule for cards of low priority SHALL still count. A card that only lists an issue or a pull request SHALL NOT alert. An ask that an earlier version left out and that already waited at the first start of this version SHALL NOT alert.

#### Scenario: Approval for a deploy
- **WHEN** an agent waits with "Approve the staging deploy", on this computer or on a linked one
- **THEN** the person's browsers get one alert

#### Scenario: Only listed
- **WHEN** a pull request or an issue from a connected tool appears in the inbox
- **THEN** no alert is sent for it

#### Scenario: Waiting since before the update
- **WHEN** three asks about pull requests wait while this version starts for the first time
- **THEN** none of them alerts, and the next one does

### Requirement: Alerts Are Turned On And Off Per Browser
Settings SHALL show whether notifications reach this browser, from the browser's own permission and from what the server knows, and its choice SHALL count for this browser only. When notifications cannot reach this browser, Settings SHALL say why and what to do.

#### Scenario: Turned off
- **WHEN** a person turns alerts off in one browser
- **THEN** that browser gets no further alert and the person's other browsers still do
- **AND** it stays off on the next visit, also when the browser could not drop its sign-up, and another window of it says that alerts are off

#### Scenario: Cards that wait already
- **WHEN** a person turns alerts on in a browser while twenty cards wait
- **THEN** none of the twenty alerts that browser, and the next card does

#### Scenario: An iPhone signed up before the update
- **WHEN** this version starts for the first time, and an iPhone signed up with an earlier one, whose alerts Apple refused
- **THEN** none of the cards that wait alerts that iPhone, and the next one does

#### Scenario: Blocked by the browser
- **WHEN** the browser blocks notifications for this address
- **THEN** Settings says that new cards show only while Dusk is open, and to allow notifications in the browser's own settings

#### Scenario: Signed up with an earlier Dusk
- **WHEN** the browser still holds a sign-up made with another Dusk's key at this address
- **THEN** Settings says that notifications stopped coming to this browser, and turning them on again replaces the sign-up and alerts arrive

#### Scenario: The server did not say
- **WHEN** the server gives no answer to whether this browser gets alerts
- **THEN** Settings says that it could not check, with a button to check again

### Requirement: An Alert That Is Refused Is Reported
Alerts SHALL name a contact address on a real domain, because Apple refuses others. When a push service refuses a test, Settings SHALL say that it did not get through and which service gave which reason. A refusal of a real alert SHALL be written to the server's log once per reason.

#### Scenario: A test that is refused
- **WHEN** Apple answers a test with 403 and a reason
- **THEN** Settings says that the test did not get through, that Apple refused it, and the reason

#### Scenario: A browser that is gone
- **WHEN** the push service answers that the browser's sign-up no longer exists
- **THEN** the server forgets it, and Settings says that notifications stopped coming to that browser

### Requirement: The page says when Dusk does not answer
When the live connection is lost and Dusk does not answer, the page SHALL say so in one line on every screen, in setup and over open windows. The line SHALL name what is known: that Dusk is not running, that the computer it runs on does not answer, or that this device is offline. It SHALL say from when the things on the page are, and that the page carries on by itself. On the computer that runs Dusk it SHALL show the command that starts Dusk. A restart asked for on this page SHALL keep its own message, in a notice or in the WhatsApp panel. The line SHALL show only when that message is gone and Dusk still does not answer. An interruption of a few seconds SHALL not show the line.

#### Scenario: Dusk is stopped while a page is open on its computer
- **WHEN** Dusk is stopped and a page is open on the same computer
- **THEN** within five seconds the page says "Dusk is not running", shows the command that starts it and the time of the last update, on whichever screen is open

#### Scenario: The computer sleeps while a phone has the page open
- **WHEN** nothing answers at the address of Dusk
- **THEN** the page names the computer and says that it does not answer and may be asleep or off

#### Scenario: Dusk is stopped behind Tailscale Serve
- **WHEN** the address answers with 502 because Dusk is stopped on that computer
- **THEN** the page says that Dusk is not running on that computer

#### Scenario: The wifi is off on the computer that runs Dusk
- **WHEN** the browser says it is offline and Dusk still answers on the same computer
- **THEN** the page says nothing, and a reply can be sent

### Requirement: The page carries on by itself
While Dusk does not answer, the page SHALL look for it every two seconds while it is visible, and at once when it becomes visible again or the network returns. When Dusk answers, the page SHALL load the current state and take the line away without a press. An open Workstreams screen SHALL read its rows again, because that state does not hold them. A page that comes back into view after its live connection has been silent for longer than one sign of life SHALL connect again at once. A page that is still loading the current state over a slow network SHALL NOT start that over. A connection from before Dusk was gone SHALL be replaced, also when the state was still on its way over it. Text typed meanwhile SHALL be kept.

#### Scenario: Dusk starts again
- **WHEN** Dusk is started again after a stop
- **THEN** the page shows the current state within five seconds, without a reload, and the text in an open reply is still there

#### Scenario: Workstreams is open while Dusk is stopped
- **WHEN** Workstreams shows its rows and Dusk is stopped for an hour
- **THEN** the rows are read again as soon as Dusk answers, without a press

#### Scenario: A phone on a slow network
- **WHEN** the current state needs twenty seconds to arrive, and Dusk answers all the while
- **THEN** the page shows it after these twenty seconds

#### Scenario: A phone comes out of a pocket
- **WHEN** a page was frozen for an hour and becomes visible again
- **THEN** it loads the current state at once, or says that Dusk does not answer

### Requirement: No raw error for a request without an answer
A request that got no answer SHALL be reported with the reason the line gives: "Dusk is not running", "Dusk does not answer" or "This device is offline". The browser's own words, such as "Failed to fetch", SHALL not reach the screen. Such a failure SHALL still count as uncertain where a send may have gone through.

#### Scenario: A check asked for while Dusk is stopped
- **WHEN** a person presses "Check everything now" while Dusk is stopped
- **THEN** the notice says that Dusk is not running

#### Scenario: A send behind Tailscale Serve
- **WHEN** a person sends an answer from a phone and the address says 502 because Dusk is stopped
- **THEN** the notice says that nothing was sent and gives the reason of the line, and the text stays in the box

### Requirement: Every screen opens while Dusk is stopped
A page that was open for a few seconds before Dusk stopped SHALL open every screen, window and menu of Dusk, also one that was not opened before. A screen, or a picture, table or page in a message, that could not load its content SHALL load it as soon as Dusk answers, without a press. Each request that hung while Dusk came back and fails after that SHALL be made once more. A part that got lost while the page loaded it ahead SHALL be loaded when Dusk is back. The page SHALL NOT reload to fetch a missing part while Dusk does not answer.

#### Scenario: A screen opened for the first time while Dusk is stopped
- **WHEN** Dusk is stopped and a person opens Workstreams, which this page has not shown yet
- **THEN** the screen opens and says that Dusk does not answer, and shows the work as soon as Dusk runs again

#### Scenario: The first look for tools is pressed while Dusk is stopped
- **WHEN** a person presses "Find my tools" and Dusk does not answer, and then runs again
- **THEN** Dusk looks for the tools without a second press, because the person already said yes

#### Scenario: A thread is read while Dusk stops
- **WHEN** the messages of a thread are on the screen and Dusk stops for a minute
- **THEN** the messages stay, and the new ones come by themselves when Dusk is back

### Requirement: Opening Dusk while it is stopped
A browser that has opened Dusk before, on the same computer or over https, SHALL show a page of Dusk's own when Dusk does not answer, at the latest after ten seconds. The page SHALL say what is known in the words of the line, show the command that starts Dusk on its own computer, and open Dusk as soon as it answers. While Dusk opens, the page SHALL say so and give it half a minute before it tries once more. It SHALL hold no card, message or name of a person. Every other request SHALL go to the network as before.

#### Scenario: A bookmark opened while Dusk is stopped
- **WHEN** a person opens the address of Dusk on its computer while it is stopped
- **THEN** they see "Dusk is not running" with the command, and Dusk opens by itself once it runs

#### Scenario: A phone opens Dusk while the computer sleeps
- **WHEN** a phone opens the https address and nothing answers
- **THEN** it sees that the computer does not answer and may be asleep or off, and Dusk opens by itself once it answers

### Requirement: A slow start is not a failure
While the files of the page are still on their way, the page SHALL say after eight seconds that Dusk is still loading, without a button. After thirty seconds it SHALL also offer to reload. When a file could not be loaded, or the page's program failed as it started, it SHALL say at once that Dusk could not load, and offer to reload.

#### Scenario: A phone on a slow network
- **WHEN** the page needs twelve seconds to load
- **THEN** after eight seconds it says "Dusk is still loading. It opens by itself." and then shows Dusk without a press

### Requirement: Health Lists What Needs A Look
Health SHALL start with one list of everything that does not work: a tool, an account or a plan that needs a new sign-in or cannot be read, a machine that must be connected again, the plan picked for tidying when T3 says that it cannot run, and T3 when it is missing, stopped on this computer or on another profile than this inbox's. Each entry SHALL say in plain words what is wrong and what it means, SHALL NOT show an error code, a program's error text or an address, and SHALL have one button to where it is fixed when there is such a place. One fault SHALL be listed once. The number of entries SHALL be the number on Health's badge.

#### Scenario: A key that is refused
- **WHEN** Linear answers a read with 401
- **THEN** Health says that Linear does not accept the key, with a button that opens Linear's row among the tools in Settings, ready for a new one
- **AND** it shows neither the status code nor a file name

#### Scenario: A tool that could not be read
- **WHEN** a tool cannot be reached, or does not let the sign-in read
- **THEN** Health says that it could not be read and that Dusk tries again by itself
- **AND** once a tracker could not be read for a quarter of an hour, a button opens its row in Settings

#### Scenario: A tool that was read only in part
- **WHEN** GitLab sends a to-do that cannot be read beside others that can
- **THEN** Health says that not everything in GitLab could be read, and what is missing

#### Scenario: The plan that tidies cannot run
- **WHEN** tidying runs on a schedule and T3 says that the plan picked for it is signed out, turned off, out of room or gone
- **THEN** the list names that plan, says whether tidying waits or uses another plan until then, and has a button that opens the plans for tidying
- **AND** another plan in the same state is named only among the plans

#### Scenario: The badge and the page agree
- **WHEN** one tool is refused and another could not be read
- **THEN** the list has two entries and the badge says 2

### Requirement: Health Is Green Only When It Is True
Health SHALL say that everything works only while T3 is connected on every machine that is turned on, the list is empty and the page is in touch with Dusk. While a machine is away it SHALL name that machine and say that nothing new comes in from it, or the cause when that is on this computer. While a machine can be read and not answered it SHALL say so. While the page does not hear from Dusk, Health SHALL show nothing as good and say from when its facts are. That Dusk does not answer is said by the line on top of every screen, and not a second time by Health. While T3 connects after a start, Health SHALL say that it is connecting.

#### Scenario: Dusk is stopped
- **WHEN** the server stops while Health is open
- **THEN** within seconds nothing on the page is shown as good, and it says from when its facts are
- **AND** after the server is back it shows the state of then, without a reload

#### Scenario: T3 is not connected
- **WHEN** no T3 is paired and Dusk reads none in another way
- **THEN** Health says that T3 is not connected, with a button that opens the connections, and the badge counts it

### Requirement: Health Names Every Machine
Health SHALL list each paired machine by its name and state, which is the state Connections shows: connected and through what, connecting, read only, offline and since when, to be connected again, or turned off. It SHALL give the reason Connections gives when that says more than the state. It SHALL mark this computer. A machine other than this computer that is only offline SHALL NOT count as something that needs a look, and neither SHALL one that can only be read.

#### Scenario: A laptop that sleeps
- **WHEN** another machine goes offline at 14:05
- **THEN** its row says "Offline since 14:05", the badge stays as it is, and the page says that this machine is offline and that everything else works, in neutral colours
- **AND** the row changes back by itself once the machine answers

#### Scenario: Another way to a machine
- **WHEN** a machine is reached through T3 Connect because Tailscale is off
- **THEN** its row says that it is connected through T3 Connect

#### Scenario: A machine that ended the connection
- **WHEN** a machine's T3 ends the connection
- **THEN** Health says that it must be connected again and why, with a button that opens the machines in Settings

#### Scenario: A machine that can only be read
- **WHEN** T3 on a machine lets Dusk read its threads and not answer them
- **THEN** its row says so, and the page does not say that everything works

#### Scenario: Tailscale is off on this computer
- **WHEN** a machine is reached through Tailscale alone and Tailscale is off on this computer
- **THEN** Health names that as the reason, and not only that the machine is offline

#### Scenario: T3 stops on this computer
- **WHEN** T3 on this computer has not answered for a minute
- **THEN** Health says that T3 on this computer does not answer and that Dusk connects by itself once it runs
- **AND** while its threads show from its history, that they cannot be answered

#### Scenario: No machine answers
- **WHEN** every machine is another computer and all of them are asleep
- **THEN** Health says that no machine is connected, in neutral colours, and the badge stays as it is

### Requirement: Health Shows Tools And Plans As They Are
Health SHALL show for each connected tool what came in from it, or that it could not be read. It SHALL list every plan that the T3 on this computer has turned on, and for each how much is left, that it is out of room and until when, that it is signed out, or that its room is not known. Only a state that was read SHALL be shown as good. A plan that is out of room, or that was never signed in to, SHALL NOT count as something that needs a look, unless it is the one picked for tidying. One that was signed in and is not any more has an alert in the Inbox, and SHALL count.

#### Scenario: A plan that ran out
- **WHEN** a plan has nothing left until 18:40
- **THEN** its row says that it is out of room and when it has room again, without a green tick

#### Scenario: A plan nobody has numbers for
- **WHEN** T3 gives no usage for a plan
- **THEN** its row says so, and shows neither a number nor a tick

#### Scenario: WhatsApp chats that cannot be read
- **WHEN** macOS takes back the permission to read the chosen chats
- **THEN** the row of WhatsApp says that they cannot be read, and the badge counts it

### Requirement: The Strip Names The Fault
When something needs the person, the strip at the top of every page except Health SHALL name the first entry in the words Health uses, say how many more there are, and open Health.

#### Scenario: Two faults
- **WHEN** Linear refuses the key and a machine must be connected again
- **THEN** the strip names one of them, says that there is one more, and its button opens Health
- **AND** no strip shows on Health

### Requirement: A Lane Only Where Agents Know One
The reply field SHALL offer a lane only while the folder that `wattsonDir` names exists on the computer Dusk runs on. Where it does not exist, the page SHALL NOT show the word in the reply field, and no message SHALL carry a lane to an agent, whatever the page sent and whatever a person chose before. A missing folder SHALL raise no alert and no error. The `capabilities` of `GET /api/health` SHALL say with the boolean `lanes` whether the folder exists. Where the folder exists, the button, its two choices and what they send SHALL stay as they are.

#### Scenario: Computer without the kit
- **WHEN** a person opens a card whose thread has a plan and a model, and the folder does not exist
- **THEN** the reply field shows the plan and the model, and nothing about a lane

#### Scenario: Computer with the kit
- **WHEN** the folder exists and a person picks "max lane" and sends "Go ahead"
- **THEN** the agent gets "max lane", an empty line and "Go ahead"

#### Scenario: A lane from an older page
- **WHEN** the folder does not exist and a page sends a reply or a decision with a lane
- **THEN** the agent gets the text without the lane

#### Scenario: A lane chosen before the kit went
- **WHEN** a person chose "max lane" for an answer, the folder goes, and the person sends "Go ahead"
- **THEN** the page shows and sends "Go ahead" alone

#### Scenario: Kit installed while Dusk runs
- **WHEN** the folder appears while Dusk runs
- **THEN** the button is there after the next sync, without a restart

### Requirement: One Word For One Thing In Settings
The app SHALL call an area of work a workspace wherever it names one, and SHALL NOT also call it a context. Settings SHALL call the work that Dusk does by itself tidying, as setup does, and SHALL NOT call it maintenance, automation, reconciliation or triage. Each thing that tidying does SHALL say what happens to the person's cards or conversations. The result of a run SHALL say what was cleared, added or closed, and SHALL say so when there was nothing to do. What an earlier version stored in other words SHALL be shown in today's words.

#### Scenario: A newcomer opens Settings
- **WHEN** someone who just finished setup opens Settings
- **THEN** the first page is called "General" and speaks of alerts, workspaces and tidying
- **AND** tidying lists "Clear old asks", "Clear answered conversations", "Watch tools and sign-ins" and "Summarize who waits", each with one sentence on what happens

#### Scenario: Hiding an area of work
- **WHEN** the person hides Personal in Settings
- **THEN** the switch is under "Workspaces", and once all of them are hidden the other screens say "All workspaces are hidden" and the filter by workspace says "None visible"

#### Scenario: Moving a project in Workstreams
- **WHEN** the person opens the menu on a project's row
- **THEN** the menu is headed "Workspace"

#### Scenario: A run with nothing to do
- **WHEN** tidying looks through the asks and finds no old one
- **THEN** the run says "No old asks to clear."

#### Scenario: Update from an earlier version
- **WHEN** the earlier version stored a run named "Reconcile open cards" that said "Closed 2 superseded or resolved cards."
- **THEN** after the update the run is named "Clear old asks" and says "Cleared 2 old asks."

#### Scenario: Pressed while it runs
- **WHEN** the person presses "Tidy now" while the same work runs on its schedule
- **THEN** the message says that it is running already, and does not say that it failed

#### Scenario: Tidying is off
- **WHEN** a plan is picked, tidying is off, and the person presses "Run now" on the summaries
- **THEN** the run says that tidying is off, and does not ask for a plan

#### Scenario: A run that could do nothing
- **WHEN** a run comes back that wrote or cleared nothing, because tidying is off
- **THEN** the message is headed with the name of what ran, and says why nothing was done, and does not say "done"

### Requirement: Command-K Names Settings By What Is In It
Command-K SHALL offer Settings by that name with what its first page holds, and SHALL find it by the words on that page, by the names of its other pages, and by the words an earlier version used. Reading every source again SHALL be called "Check everything now", both in Command-K and on the button in the side bar.

#### Scenario: Looking for alerts
- **WHEN** the person types "alerts", "phone", "workspaces", "tidying" or "connectors"
- **THEN** Command-K offers "Settings"

#### Scenario: An old habit
- **WHEN** the person types "automation cleanup"
- **THEN** Command-K still offers "Settings"

### Requirement: A DONE Closes Only What It Answers
A DONE from the agent SHALL leave open every question that nobody answered, however many answers and DONEs came before it, also after a restart of the server. A DONE SHALL still close all questions of its thread when all it answers is a question the operator typed in T3 about how things stand. It SHALL close a question of its own run after which nobody wrote. It SHALL close a question whose default was due, and a failure that asked for nothing, when no message of the operator led to it. While T3 does not show what led to it, that closes nothing. It SHALL close the question under which the operator typed words in T3 that name none of several open questions, when it is the DONE to these words or a later one. What a DONE answers SHALL be read from the run T3 names on it, and from the order of the messages where T3 names none. A question a DONE left open SHALL close only by an answer on its card, by words that name it or by the very words it asks for, unless the DONE answered a question back. What was written before the first start with this rule SHALL be read as before, so that no card comes back with an update. The draft of an open question SHALL wait as long as the question. A card that asks for more than the drafts of its message SHALL stay open when these are confirmed or sent back in Comms, and when the agent is done with that.

#### Scenario: Two of three answered
- **WHEN** an agent asks three things in one message, the operator answers two of them on the card, one after the other, and the agent says DONE to each
- **THEN** the card is still open with the third

#### Scenario: A restart between the two
- **WHEN** the server restarts between these two DONEs
- **THEN** the card is still open with the third

#### Scenario: One DONE for two answers
- **WHEN** the operator answers two of these three things and the agent says DONE once for both
- **THEN** the card is still open with the third, also after a later DONE for something else

#### Scenario: An answer typed in T3
- **WHEN** a draft waits in a thread, the agent then asks something, the operator types an answer in T3 that names neither, and the agent says DONE
- **THEN** the question closes and the draft still waits

#### Scenario: Words that wait behind an answer
- **WHEN** a draft waits and the agent asks something after it, the operator answers the draft on its card and at once types in T3 "Make it short, please"
- **THEN** the agent's DONE to the draft leaves the question open, and its DONE to these words closes it

#### Scenario: A question back
- **WHEN** the operator asks something back about one of three things that a card asks, on the card or in T3, and the agent answers DONE
- **THEN** the card is still open with all three

#### Scenario: A note about a draft
- **WHEN** a draft and a question wait in one thread, the operator confirms the draft, and the agent says DONE
- **THEN** the draft is closed and the question's card is still open

#### Scenario: A card with a draft and a second question
- **WHEN** a card asks to send a draft and to pick a menu, the operator confirms the draft in Comms, and the agent says DONE
- **THEN** the card is still open and takes an answer about the menu

#### Scenario: The second question first
- **WHEN** the operator picks the menu on such a card and then confirms the draft in Comms
- **THEN** the card closes

#### Scenario: Another agent's message
- **WHEN** a question without a due default waits, another agent writes in the thread, and the agent says DONE
- **THEN** the card is still open

#### Scenario: The default was due
- **WHEN** a question's default was due, the agent goes on by itself and says DONE
- **THEN** its card closes

#### Scenario: Who wrote what cannot be read
- **WHEN** a question's default was due, the operator asks something back in T3, and the agent says DONE while T3's data on its runs cannot be read
- **THEN** the card is still open, also once that can be read again

#### Scenario: A new task after the DONE
- **WHEN** a DONE left a question open and the operator types a new task in T3 that does not name it
- **THEN** the card is still open

#### Scenario: An answer to the older question
- **WHEN** a question about a menu took the place of one about a label, the operator opened the older one again, and types in T3 "Red for the label, and look at the logs"
- **THEN** both cards are still open

#### Scenario: A yes after long work
- **WHEN** the agent asks one question, writes 70 more messages, the operator types "Yes, please" while the server is off, and the agent says DONE
- **THEN** the card closes

#### Scenario: The update
- **WHEN** the server first starts with this rule on an inbox with closed cards and threads whose questions a DONE closed
- **THEN** no card comes back

#### Scenario: Away for a while
- **WHEN** the agent asks something while the server is off, and more than 60 messages and a DONE for something else follow
- **THEN** the question has a card after the next start, also when the first read of the older messages failed

### Requirement: A Card Opened Again By Hand Stays Open
A card that the operator opened again, alone, in a batch or with Undo, SHALL stay open until it is answered or something newer settles it: a DONE, the same question asked again, or a settled thread. A reminder of a reopened plain question SHALL keep the original message and leave the card open. What was written before it was opened again SHALL NOT close it, and neither SHALL a rule, a merged pull request, a duplicate, a newer question about something else, or a sync that was reading at that time, also when the agent asked the same again since. It SHALL take an answer like any other card, also in a thread that was settled before. An answer typed in T3 after that SHALL close it. A health alert, a tracker card, an item of a linked service and a request of T3 SHALL follow their source as before.

#### Scenario: Opened again after a DONE
- **WHEN** a DONE closed a card, the operator opens it again, and syncs follow
- **THEN** the card is open, and an answer on it goes out

#### Scenario: Undo
- **WHEN** the operator marks a card done, the agent says DONE to something else, and the operator presses Undo
- **THEN** the card is open after the next syncs

#### Scenario: A rule that hides it
- **WHEN** a rule hides a card and the operator opens it again
- **THEN** the card is open after the next syncs

#### Scenario: Answered in T3 later
- **WHEN** the operator opens a card again and then types yes in T3
- **THEN** the card closes

#### Scenario: Its thread was settled
- **WHEN** the operator opens a card of a settled thread again
- **THEN** the card stays open and takes an answer, and it closes when the thread is settled once more

### Requirement: The page says that Dusk is being updated
When the update command stops Dusk to start another version in its place, every open page SHALL say that Dusk is being updated and that the page carries on by itself. It SHALL show no command that starts Dusk. A page that is opened or reloaded in the same browser meanwhile SHALL say the same, and so SHALL a request that fails. When Dusk does not answer for three minutes, the page SHALL say what it finds then, with the command. A stop for any other reason SHALL NOT be called an update.

#### Scenario: An update runs while a page is open
- **WHEN** a person updates Dusk in a terminal and the update stops the old version
- **THEN** the page says "Dusk is being updated" instead of "Dusk is not running", without a command, until the new version answers

#### Scenario: The page is reloaded in the middle of it
- **WHEN** a person reloads the page on the computer that runs Dusk while the update changes over
- **THEN** the page that the browser keeps for a stopped Dusk says "Dusk is being updated", and opens Dusk as soon as it answers

#### Scenario: Dusk is stopped by hand
- **WHEN** a person stops Dusk, also after an update that a power cut ended
- **THEN** the page says "Dusk is not running", with the command

#### Scenario: Neither version starts
- **WHEN** Dusk does not answer for three minutes after the update stopped it
- **THEN** the page says "Dusk is not running", with the command

### Requirement: An open page takes the version that runs
Each time Dusk answers again, an open page SHALL find out whether it is made of the files that Dusk gives out now. When it is not, it SHALL load itself anew without a press, as soon as that takes nothing from the person: no text that is typed and not sent, no attached file, no selection, no pick that is not saved yet, no open window or menu, no text field in use, no dictation, no change on its way, and no press or key for thirty seconds. Until then one line on top SHALL say that Dusk runs another version, with one button that loads the page anew at once. The page SHALL come back to the screen, the card, the list and the conversation in Comms or the section of Settings that was open, and SHALL say once which version runs. Text typed in a reply SHALL still be there. The page SHALL NOT load itself anew twice for the same version, and SHALL NOT do so after a start of the version it is from.

#### Scenario: Nothing is typed
- **WHEN** Dusk is updated while a page shows a card and nobody touches it
- **THEN** the page loads itself anew as soon as the new version answers, shows the same card, and says which version runs

#### Scenario: A reply is half typed
- **WHEN** Dusk is updated while a reply is half typed
- **THEN** the page stays as it is and says in one line that Dusk runs another version, and the button in it brings the new page with the text in the reply

#### Scenario: The reply is sent
- **WHEN** the person sends that reply instead, and touches nothing for thirty seconds
- **THEN** the page loads itself anew by itself

#### Scenario: Dusk refuses the page right after the update
- **WHEN** the new version cannot say yet whose device the page is on, or somebody has to sign in first
- **THEN** the page finds out about the new version as soon as it is let in

#### Scenario: Dusk only starts again
- **WHEN** Dusk is restarted without another version
- **THEN** the page carries on as it is

#### Scenario: Back to the version before
- **WHEN** a person runs `update.sh --back`
- **THEN** the open page takes the page of the version before in the same way

### Requirement: The command that starts Dusk works in every state
Where a page gives a command that starts Dusk, that command SHALL start it whether Dusk is only stopped, was taken out of the login, or was never put in, on Linux and on a Mac, from any folder. For a service that `scripts/keep-running.sh` wrote it SHALL be `keep-running.sh start` of that copy, with the name of the service when it has one of its own. For a Dusk that ran in a terminal it SHALL be `start.sh` of that copy. A service that somebody set up by hand SHALL keep the command of its service manager. A path in the home folder SHALL begin with `~`, and a path with a space or a quote SHALL work as it is shown.

#### Scenario: Stopped and taken out of the login
- **WHEN** a person stops Dusk with `keep-running.sh stop` and types the command that the open page then shows
- **THEN** Dusk runs again, starts at every login again, and the page goes on

#### Scenario: Never put in
- **WHEN** Dusk ran in a terminal, the terminal was closed, and the person types the command that the open page then shows
- **THEN** Dusk runs in that terminal, and the page goes on

#### Scenario: A service set up by hand
- **WHEN** the service that runs Dusk was not written by `keep-running.sh`
- **THEN** the page shows the restart command of systemd or launchd for that service, and nothing writes over its file

#### Scenario: Update from the page
- **WHEN** About or the WhatsApp page shows how to update Dusk
- **THEN** the command is `sh ~/dusk/scripts/update.sh` for a copy in that folder, and works in any folder

### Requirement: Tidying That Cannot Run Says What It Waits For
A part of tidying that needs a plan SHALL NOT run while no plan can serve it, and SHALL leave no record of a run then. Settings SHALL show on its row what it waits for in place of a result: the pick of a plan, tidying to be switched on, one of the person's plans to be able to serve, or the end of a pause. The row SHALL then show no state, no last run and no button to run it, and SHALL keep its switch. A run of all parts SHALL leave it out and SHALL say what the others did. What an earlier version stored of runs that did nothing for one of these reasons SHALL NOT be shown.

#### Scenario: No plan is picked
- **WHEN** no plan is picked and tidying runs, by hand or on its schedule
- **THEN** the row of "Summarize who waits" says "Pick a plan to get summaries." and shows neither "Done" nor a last run
- **AND** "Recent runs" lists the other three parts only

#### Scenario: A plan is picked
- **WHEN** the person picks a plan
- **THEN** the row says "Not run yet" with its button, and after a run what that run did

#### Scenario: Tidying is off
- **WHEN** a plan is picked and tidying is switched off
- **THEN** the row says "Turn tidying on to get summaries."

#### Scenario: Pressed in an old window
- **WHEN** a window from before still offers "Run now" on that part and the person presses it
- **THEN** the answer says what the part waits for, and does not say that it is running already or done

### Requirement: Recent Activity In The Person's Words
Recent activity SHALL begin each entry with what the person did, in the words of the buttons they pressed, followed by the title of what it was about. A title SHALL have two lines before it is cut. An entry SHALL give its time once as how long ago and once as day and hour, SHALL give a time it speaks of on the clock of the person's browser, and SHALL NOT show a name that only the code uses. It SHALL name a plan and a model as the plan list names them. What an earlier version stored of cards that were closed, hidden, snoozed or opened again, one or several at once, SHALL be shown in the same words. An entry about a card or a conversation that Dusk still holds SHALL open it.

#### Scenario: Closed, opened again and hidden
- **WHEN** a person marks a card as done, reopens it, and hides another one
- **THEN** the entries begin with "Hidden", "Reopened" and "Done", and none says `marked_done_in_inbox` or `hidden_by_operator`

#### Scenario: Taken back
- **WHEN** a person marks a card as done and presses "Undo"
- **THEN** the entry says "Back in Open" and the title of the card, and opens that card

#### Scenario: A long title
- **WHEN** the title of a card is longer than one line
- **THEN** the entry still shows what happened to the card, and the title goes on in a second line

#### Scenario: Snoozed
- **WHEN** a person snoozes a card until tomorrow at nine
- **THEN** the entry says "Snoozed" and until when, on the clock of their browser

#### Scenario: Another model for a thread
- **WHEN** the person picks another model in a reply box
- **THEN** the entry says "Model set for" and the title of the thread, and below it the plan, the model and its effort by the names in the list

#### Scenario: An entry leads to its card
- **WHEN** the person presses the entry of a card they closed an hour ago
- **THEN** Recent activity closes and that card opens

### Requirement: The Keyboard's Place Shows
Every control that the keyboard can reach SHALL show a ring while the keyboard is on it, except where the control marks that by itself in another way. A press with the mouse SHALL show none, except on a field to type in, where it shows that the next key goes there.

#### Scenario: Through the side bar by Tab
- **WHEN** the person moves through the side bar with Tab
- **THEN** each entry shows a ring as the keyboard comes to it

#### Scenario: On the chosen row
- **WHEN** the keyboard comes to the row that is chosen in the side bar, in the inbox or in Comms
- **THEN** its ring shows above the colour that marks the row as chosen

### Requirement: One Press Turns Alerts On
In setup, in Settings and on a phone, one press SHALL lead to the browser's own question, sign the browser up and send one test alert to it. The page SHALL say what it waits for: the question, the sign-up or the test. It SHALL say when the test alert reached the browser and what to do when the person did not see it, and SHALL say so when it did not come. All of them SHALL take these words and this behaviour from one place.

#### Scenario: First time
- **WHEN** a person turns alerts on and chooses Allow
- **THEN** alerts are on in this browser, and a test alert comes with no further press
- **AND** the page says that it reached this browser, and where to allow notifications for a person who did not see it

#### Scenario: A Mac asks for itself
- **WHEN** the test alert reached Chrome, Edge or Firefox on a Mac, and macOS asks whether that browser may show notifications
- **THEN** the page says that this question stands in the top right corner of the screen, and how to answer it

#### Scenario: An app of its own on a Mac
- **WHEN** a person turns alerts on in Dusk as an app of its own on a Mac, installed by Chrome or added to the Dock by Safari, where macOS asks and the browser does not
- **THEN** the page names the card in the top right corner of the screen and how to answer it, while it waits for the answer

#### Scenario: The first sign-up takes long
- **WHEN** the browser takes half a minute to sign up with its push service, as a new one can
- **THEN** the page says that the browser signs up and that the first time takes long

#### Scenario: No answer to the question
- **WHEN** the person closes the browser's question without an answer
- **THEN** nothing comes while Dusk is closed, and the page says to ask again and choose Allow

#### Scenario: A browser that asks quietly
- **WHEN** Edge or Chrome asks with a crossed-out bell beside the address alone, tells the page within seconds that nobody answered, and takes the bell away after 18 seconds
- **THEN** the page names that bell
- **AND** when the person allows notifications there later, alerts turn on and the test alert comes with no further press
- **AND** a person who comes back when the bell is gone reads that the browser has not allowed notifications yet, beside "Ask again", which brings it back

#### Scenario: A yes after the page
- **WHEN** a person turns alerts on, goes on without an answer or chooses Block, and allows notifications later, beside the address or in the browser's settings
- **THEN** alerts turn on and one test alert comes with no further press, also when the page with the button is gone or was loaded again since

#### Scenario: The question was clicked away
- **WHEN** the person clicks the browser's question away and presses the button again
- **THEN** the browser asks again and signs up once

#### Scenario: Switched back while the browser asks
- **WHEN** the person switches alerts off in Settings again before they answer the browser's question
- **THEN** an answer that comes later turns nothing on

#### Scenario: Switched off while the browser signs up
- **WHEN** the person switches alerts off while the browser still signs up or a test is on its way
- **THEN** alerts go off as soon as that is over, and no test follows
- **AND** a person who switches them on again before that has them on afterwards

#### Scenario: Two windows
- **WHEN** a press got no answer, and alerts are turned on and off again in another window
- **THEN** the first window says that they are on, no longer that nobody answered, and turns nothing on afterwards
- **AND** what a page says about a press goes whenever another window or the browser's settings change whether alerts are on

#### Scenario: The test does not come
- **WHEN** the push service took the test and the browser does not show it within 20 seconds
- **THEN** the page says that there is no sign of it yet and what to check, and offers another test

#### Scenario: The same alert again
- **WHEN** an alert comes while an earlier one with the same tag still stands, such as a second test
- **THEN** it rings and shows again

### Requirement: A New Sign-Up Is Not Taken For A Gone One
A push service may not know a browser for some seconds after it signed up. When it says in the first half minute that a browser is gone, the server SHALL keep the browser. A test SHALL be sent again until the push service takes it or that time is over. After that time a browser that is gone SHALL be forgotten.

#### Scenario: Google does not know the browser yet
- **WHEN** Google answers the first two tries with 410 and takes the third one two seconds after the sign-up
- **THEN** the test alert arrives, and the browser goes on getting alerts

#### Scenario: A card in these seconds
- **WHEN** a card needs the person while their only browser is not known yet
- **THEN** the browser stays signed up, and a later pass alerts it for that card

#### Scenario: Really gone
- **WHEN** the push service still says after half a minute that the browser is gone
- **THEN** the server forgets it, and the page says that the test did not reach this browser

### Requirement: Alerts Work In Every Usual Browser
Alerts SHALL work in Chrome, Edge, Firefox and Chromium, also as the Linux systems ship it and as a beta, in Brave once its push service is on, and in Safari on a Mac and on an iPhone's Home Screen. The server SHALL send alerts to the push services on its own list and to no other address, so that nobody can make it send to an address inside the person's network. The list SHALL hold only names that the browsers' own sources or documents give, and `jmt17.google.com` SHALL count only as that whole name. Each alert SHALL go out as urgent, since a push service may hold back any other while a phone or a computer saves power.

#### Scenario: Chromium of a Linux system
- **WHEN** a person turns alerts on in Debian's Chromium, whose push service is at `jmt17.google.com`
- **THEN** the server takes the sign-up, and alerts arrive

#### Scenario: A phone that sleeps
- **WHEN** a card needs the person while their phone lies on the table and saves power
- **THEN** the push service hears that the alert is urgent, and Apple and Google bring such a one at once

#### Scenario: An address that is not on the list
- **WHEN** a sign-up names `https://192.168.1.10/`, `https://router.local/`, `https://evil.jmt17.google.com/` or `https://www.google.com/`
- **THEN** the server refuses it and sends nothing there

### Requirement: A Browser That Cannot Get Alerts Says What To Do
Where alerts cannot work, the page SHALL say why in plain words and what to do, for the device it is open on, and SHALL name browsers that can when another one is the only way. A sign-up that failed SHALL leave nothing behind in the browser, and the page SHALL say that alerts stopped only where they had been on.

#### Scenario: A service nobody knows
- **WHEN** the server refuses a browser because its push service is not on the list
- **THEN** the page says that nothing comes to this browser while Dusk is closed, why, and which browsers on this device get notifications
- **AND** it does not say that they stopped, also on the next visit

#### Scenario: Brave as it comes
- **WHEN** Brave refuses to sign up because its push service is off
- **THEN** the page names the setting to switch on and says to start Brave again

#### Scenario: Blocked
- **WHEN** the browser blocks notifications, by the person's choice or because the window is private
- **THEN** the page says where this browser allows them, and that a private window may never allow them
- **AND** in an app of its own the page says where its settings are: on Windows and Linux behind the dots in the title bar, under the name the browser gives them there, and elsewhere with the device

#### Scenario: Another page of this computer in Safari
- **WHEN** Safari blocks Dusk at `127.0.0.1` or `localhost`, which it also does after "Allow" when a page with the same name and another port has alerts already
- **THEN** the page also says so and gives Dusk's other address on this computer, which Safari takes for a page of its own

#### Scenario: Plain http, or an iPhone's Safari
- **WHEN** the page is open over plain http away from Dusk's own computer, or in Safari on an iPhone
- **THEN** the page says to use an https address, or to put Dusk on the Home Screen first and turn alerts on there

#### Scenario: The browser does not reach its push service
- **WHEN** the browser has not signed up a minute after the person allowed alerts, as behind a firewall
- **THEN** the page says that the browser could not reach the service that brings its alerts and what to check, and the button works again

#### Scenario: The browser does not let Dusk work in the background
- **WHEN** the browser refuses that because it does not trust the certificate of the address, or keeps no data for it
- **THEN** the page says that this did not work, why, and what to do about each, and does not send the person to their internet connection

#### Scenario: The browser does not say what it is signed up with
- **WHEN** the browser gives no answer to that question
- **THEN** a person who never allowed alerts reads after three seconds at most that they are off, beside the choice that turns them on
- **AND** any other person reads after ten seconds at most that the page could not check, beside a button to check again
- **AND** each of the two takes twice as long at most where the page has just loaded

#### Scenario: A page that an alert opened on an iPhone
- **WHEN** the browser is signed up and reports a permission as if nobody had allowed alerts, as an iPhone does on a page that an alert opened
- **THEN** the page says that alerts are on

#### Scenario: Dusk stops in between
- **WHEN** the browser signed up and Dusk gives no answer
- **THEN** the page says that this did not work and why, new cards show while Dusk is open, and the next press works
- **AND** it does not say that notifications stopped, also in a browser that does not let go of the sign-up

### Requirement: A Field In A Card Keeps The Caret
When the conversation of an open card arrives or grows, the app SHALL keep the caret in the field of the card that the person is in, with all that was typed, and SHALL keep that field where it stands on the screen as far as the length of the conversation allows. What the person opens above the field by a press SHALL stay in sight instead. While the person is in no field, an arriving conversation SHALL bring the question of the card on the screen. Messages that arrive as history SHALL NOT move in one by one.

#### Scenario: Typing before the conversation is there
- **WHEN** a person opens a card on a phone, taps the field of an agent's question and types, and the conversation arrives in the middle of a word
- **THEN** the caret stays in the field, the keyboard stays open, and the next letters stand behind the first ones
- **AND** the field is still on the screen, above the keyboard

#### Scenario: Every field of a card
- **WHEN** a person types into the draft of a card, or into the reply box below the conversation, and the conversation arrives meanwhile
- **THEN** the caret stays in that field, and all that was typed is there

#### Scenario: Something above the field grows later
- **WHEN** a person types into a field, and the full text of a long question or a picture above it comes only then
- **THEN** the field stays where it stands on the screen

#### Scenario: Reading a card
- **WHEN** a person opens a card, is in no field, and the conversation arrives
- **THEN** the card shows its question
- **AND** it does so too when the person was back in the list of cards at that moment and opens the card again

#### Scenario: Earlier messages
- **WHEN** a person has opened a long message in full and loads earlier messages
- **THEN** the message stays open, and the earlier ones stand above without moving in

### Requirement: Mentions In The Logs Of The WhatsApp Bridge
A log of the WhatsApp bridge has WhatsApp's own numbers for the people in a mention, and does not say whose they are. In what is read from it, a linked ID in a mention or in the place of a sender SHALL show as "Group member" with its last four digits. A note of WhatsApp's own in the place of a sender SHALL show as "Group member" with four digits that tell it from another note. The ID and the key of a message SHALL stay those of the text in the log. A message that speaks to somebody whom the user mentions in that log SHALL count as one to somebody else.

#### Scenario: A mention in a log
- **WHEN** a log has the line "Dana Reyes: @123450000000001 can you print them?"
- **THEN** it shows as "@Group member 0001 can you print them?" and a conversation that was archived stays so

#### Scenario: Somebody the user knows
- **WHEN** the user wrote "@123450000000001 thanks" earlier in that log, and its newest message is "@123450000000001 can you print them?"
- **THEN** the conversation does not wait on the user

### Requirement: Settings Follows What Happens Elsewhere
While Settings is open it SHALL show tidying as it is now: a run that began or ended, a switch set in another window, and a plan picked elsewhere, without a reload and without a notice. A change the person is making on the page SHALL NOT be undone by it, and a read that fails SHALL leave the page as it is and SHALL be tried again.

#### Scenario: Tidying runs while the page is open
- **WHEN** tidying runs on its schedule while Settings is open
- **THEN** each part shows that run and its time within a few seconds

#### Scenario: Two windows
- **WHEN** the person turns tidying off in one window while Settings is open in another
- **THEN** the other window shows it as off

### Requirement: Search Leads To Every Place
Search SHALL find each screen, each part of Settings, each machine and each tool by the words a person would type for it, and SHALL switch between dark and light mode and open the list of keys. A part of Settings SHALL open at that part, also when Settings is open already, and what the person began on that tab SHALL stay. Once the person does something, the page SHALL NOT move by itself any more. A place SHALL NOT stand before a card, a thread or a message unless the typed words begin its name. When more matches than Search shows, it SHALL say how many are left out.

#### Scenario: A part of Settings
- **WHEN** the person types "quiet hours" and presses Enter
- **THEN** Settings opens with the alerts at its top

#### Scenario: Settings is open already
- **WHEN** the person picked another plan in Settings without saving it, and opens the alerts from Search
- **THEN** Settings goes to the alerts, and that plan is still picked

#### Scenario: A row that comes late
- **WHEN** the person opens a tool from Search, and opens Search again before the row of that tool is on the page
- **THEN** Search keeps the keyboard, and the page stays where it is

#### Scenario: A word that cards say too
- **WHEN** a card is named "Update the billing docs" and the person types "update"
- **THEN** the card is the first line, and the part of Settings about updates stands below it

#### Scenario: A machine
- **WHEN** a machine named Studio is connected and the person types "studio"
- **THEN** the list has the cards and threads of Studio, and a line for the machine that opens Connections

#### Scenario: More than fits
- **WHEN** 40 cards match the typed word
- **THEN** the list ends with the number of hits that it leaves out

### Requirement: Keys As They Are On This Computer
Wherever the app names a key, it SHALL show `⌘` on a Mac, an iPhone and an iPad, and `Ctrl` elsewhere. The list of keys SHALL say in plain words what each key does.

#### Scenario: On Windows
- **WHEN** the person presses `?` in a browser on Windows
- **THEN** the list shows `Ctrl+K` for Search

### Requirement: An Empty Inbox Says Only What Dusk Can Know
While no T3 is connected, an Inbox without open cards SHALL NOT say that the person is caught up. It SHALL say why nothing comes in, and offer a button to the place where that is fixed, when there is one. While Dusk still connects to T3 it SHALL say that. When T3 answers, the words SHALL change without a reload. T3 on this computer counts as connected while Dusk reads its history, and not while reading it fails.

While one machine answers and another one, or T3 on this computer, has not for a minute, the empty Inbox SHALL name it and say that nothing new comes in from it, with a button when that machine must be connected again. When older threads or questions were left out, it SHALL say that something may still wait in T3. While a group or a thread is picked and cards wait outside it, it SHALL say how many, also while no T3 is connected or threads were left out. The lists of snoozed and of closed cards SHALL count such cards too.

Where only the list shows, such as on a phone, an empty list SHALL say the same as the Inbox says next to the list on a wide screen, with the same button.

#### Scenario: Setup skipped
- **WHEN** a person skips setup and no T3 is connected
- **THEN** the empty Inbox says that T3 is not connected, and its button opens the connections
- **AND** it does not say that they are caught up

#### Scenario: Dusk starts
- **WHEN** Dusk has just started and still connects to T3
- **THEN** the empty Inbox says that it is connecting, and changes by itself once T3 answers

#### Scenario: T3 is closed on this computer
- **WHEN** T3 on this computer has not answered for a minute and no other machine is connected
- **THEN** the empty Inbox says that T3 there does not answer and that Dusk connects by itself once it runs

#### Scenario: A phone
- **WHEN** a person opens an Inbox without open cards on a phone, with or without T3
- **THEN** the list shows the same words as a wide screen, and the same button

#### Scenario: A laptop that sleeps
- **WHEN** T3 is connected, nothing is open and another machine is offline
- **THEN** the empty Inbox says that they are caught up and that nothing new comes in from this machine

#### Scenario: A machine that must be connected again
- **WHEN** T3 is connected, nothing is open and another machine has refused for a minute
- **THEN** the empty Inbox says that this machine must be connected again, with a button to the connections

#### Scenario: Another T3 is open on this computer
- **WHEN** Dusk was set up with another T3 than the one that is open on this computer, and another machine is connected
- **THEN** the empty Inbox says that, and not that T3 on this computer does not answer

#### Scenario: Cards in another group
- **WHEN** a group without open cards is picked and cards wait in another one
- **THEN** the empty Inbox does not say that the person is caught up, but how many cards wait outside this view

#### Scenario: Snoozed cards in another group
- **WHEN** a group is picked and the only snoozed card belongs to another one
- **THEN** the list of snoozed cards says that one snoozed card is outside this view, and not that nothing is snoozed

#### Scenario: T3 here ends the connection while its history is read
- **WHEN** T3 on this computer refuses the connection and Dusk still reads its history
- **THEN** the empty Inbox says that the person is caught up
- **AND** Health says that the threads of this computer show but cannot be answered

#### Scenario: The history of T3 here cannot be read
- **WHEN** T3 on this computer is closed, no other machine is connected and every attempt to read its history fails
- **THEN** the empty Inbox says that T3 is not connected or does not answer, and not that the person is caught up

#### Scenario: T3 is closed here while another machine answers
- **WHEN** T3 on this computer has not answered for a minute, its history cannot be read, and another machine is connected
- **THEN** the empty Inbox says that T3 on this computer does not answer and that nothing new comes in from it

#### Scenario: A search that finds nothing
- **WHEN** the person typed a search and no card matches
- **THEN** the Inbox says that no card matches, with or without T3

### Requirement: One Choice Says How Dusk Alerts In A Browser
Settings SHALL offer one choice for this browser: "Off", "Notifications" and "Notifications with sound". A browser that got alerts before this version SHALL have "Notifications". Another window of the same browser SHALL follow at once. Only a press on the choice SHALL ask the browser for its permission. Where the browser gives none, the choice SHALL still count for the open page, and the page SHALL say that notices come only while Dusk is open, why, and what to do.

#### Scenario: Alerts on since before
- **WHEN** a person who has alerts on opens this version for the first time
- **THEN** the choice says "Notifications", nothing asks them, and alerts come without a sound

#### Scenario: Off
- **WHEN** a person chooses "Off" in one browser
- **THEN** that browser shows no notice, no notification and plays nothing, and their other browsers go on as before

#### Scenario: The browser refuses
- **WHEN** a person chooses "Notifications with sound" in a private window that refuses notifications
- **THEN** new cards show in the open page and ring there
- **AND** the page says that this is so only while Dusk is open, and what stands in the way of the rest

#### Scenario: Between the two
- **WHEN** a person who has "Notifications" chooses "Notifications with sound", or the other way round
- **THEN** the browser asks nothing, and the next card that needs them follows the new choice, also while Dusk is closed

#### Scenario: The server does not answer
- **WHEN** a person changes the choice twice in a row and neither change reaches the server
- **THEN** the choice stands again on what the server took last, and the page says that it could not change it

### Requirement: A New Card Shows In The Open Page
While Dusk is in view, a card that newly needs the person SHALL show as a notice at the top right, and on a phone at the top, with its title, its workstream and "Open". It SHALL follow the same rules as an alert: the kinds that are on, the quiet hours, snoozed and hidden cards. Several at once SHALL be one notice that says how many. There SHALL be no notice for the card on the screen, none for a newer card of its thread, which the open card itself leads to, and none during setup. A notice SHALL stand under the buttons in the head of the page and cover no action of a card, no row of the list and not the reply field. The words of the page SHALL NOT be read through it. It SHALL go when its card is opened or answered, on any device.

#### Scenario: A card while the person works in Dusk
- **WHEN** an agent asks a question while the person reads another card
- **THEN** a notice at the top right names the card and its workstream, "Open" opens it, and the system shows no notification in that browser

#### Scenario: Five at once
- **WHEN** a linked machine brings five cards
- **THEN** one notice says that five new cards need the person, and names their workstreams

#### Scenario: Dusk is open and out of view
- **WHEN** a card needs the person while Dusk is open behind another window or in another tab
- **THEN** the system's notification comes, as with Dusk closed

#### Scenario: No notification goes to this browser
- **WHEN** a card needs the person while Dusk is out of view in a browser that gets no notification for it, such as one whose last notification was refused
- **THEN** the notice waits at the top right for the next look at Dusk

#### Scenario: A tablet is turned
- **WHEN** the page changes between phone and computer while a notice stands
- **THEN** the notice stands at its place in the page as it is now

#### Scenario: The person did it
- **WHEN** the person opens a card again, takes a Done back, raises a priority or removes a rule that hid cards
- **THEN** none of the cards that come back alerts

### Requirement: One Short Sound
With "Notifications with sound" a card that alerts SHALL come with one short sound that is heard beside music and in a room with people. The open page SHALL play Dusk's own sound, in one window of the browser. Where no page can, the system's notification SHALL ring where the system does that. Cards that come within ten seconds SHALL ring once. There SHALL be no sound in the quiet hours, also not for an urgent card, and none for a card that was answered, snoozed or hidden before it rang. With "Notifications" everything SHALL be silent, the system's notification included.

#### Scenario: Two windows of one browser
- **WHEN** a card needs the person while two windows of one browser have Dusk open
- **THEN** one of them rings, once, and the system's notification in that browser is silent

#### Scenario: Before the first press
- **WHEN** a browser allows no sound because nobody pressed anything in the page since it was opened
- **THEN** no error shows, the system's notification rings where the system does that, and the first press in the page allows the next sound
- **AND** where nothing could ring, the page says so once at the next look, with a button that allows sound

#### Scenario: Headphones that sleep
- **WHEN** a card needs the person and what plays the sound takes some seconds to wake up
- **THEN** the page rings once it is awake, and where it does not start within five seconds the page says at the next look that it could not ring

#### Scenario: An hour without a sound
- **WHEN** a card needs the person, and the computer's sound starts a moment later than the page plays
- **THEN** the sound is heard from its beginning

#### Scenario: Answered on the phone
- **WHEN** a person answers a card on their phone while their laptop sleeps, and the laptop wakes later
- **THEN** the laptop does not ring for that card

#### Scenario: An urgent card at night
- **WHEN** an urgent card needs the person in the quiet hours
- **THEN** it alerts them without a sound

### Requirement: The Choice Says What The Sound Does Here
"Play it" beside the choice SHALL play the sound, whatever is chosen. While the browser holds the sound back because nobody pressed anything in the page since it was opened, the choice SHALL say so in one sentence, until the next press. Where a browser rings less than the choice promises, the page SHALL say so in one sentence beside the choice, for this browser on this device, and SHALL say nothing about it elsewhere. The page SHALL NOT promise a sound that this browser cannot play.

#### Scenario: The page was opened again
- **WHEN** a person who has "Notifications with sound" loads Settings again, and the browser lets nothing ring before a press
- **THEN** the choice says that the browser holds the sound back until they press something there, and the line goes with the next press

#### Scenario: Chrome on a Mac
- **WHEN** a person opens the choice in Chrome or Edge on a Mac, whose notifications have no sound
- **THEN** the page says that Dusk rings while it is open in a tab, and that the notification comes without a sound when it is closed

#### Scenario: Safari on a Mac
- **WHEN** a person opens the choice in Safari on a Mac, which rings when it is told to
- **THEN** nothing about a missing sound stands there, and a card rings with Dusk closed

### Requirement: An Alert Goes Where The Person Is Not
The server SHALL decide about a card once. It SHALL ask the open pages first and wait two seconds for them at most, read the card again, and send the system's notification to every signed-up browser except one in which the person works in Dusk at that moment. A page that does not answer SHALL count as closed. The server SHALL note a card as told only once a push service took the notification, a page in use has it or, where no browser is signed up for it, any open page has answered, so that nothing which stops the server loses an alert. It SHALL note that at the first one of them. When it stops, it SHALL start no more alerts, and SHALL wait two seconds at most for the push services that have one, so that the next start sends no second alert for the same card.

#### Scenario: On the computer, with a phone in the pocket
- **WHEN** a card needs the person while they work in Dusk on a computer
- **THEN** the computer shows the notice, and the phone gets its notification

#### Scenario: Answered within these seconds
- **WHEN** a card is answered in T3 or on another device while the server waits for the pages
- **THEN** no browser gets a notification for it

#### Scenario: The server stops while an alert is on its way
- **WHEN** the server stops after it asked the open pages about a card and before one of them or a push service has answered
- **THEN** the alert goes out after the next start of the server, unless somebody has dealt with the card by then

#### Scenario: A push service answers while the server stops
- **WHEN** a push service has a notification as the server is told to stop, and takes it a moment later
- **THEN** the card counts as told, and the next start sends no second notification for it

#### Scenario: A page that went to sleep
- **WHEN** a phone has Dusk open and its screen is off
- **THEN** the phone gets the notification

### Requirement: Every Place Reads Markdown the Same Way
Wherever the app shows words that an agent, a person or a tool wrote, it SHALL read them as Markdown with one reader and SHALL NOT show the marks themselves. A place that holds a whole text SHALL draw it as a page. A place that holds one line SHALL show the words only: a list, a table, a heading and a block of code become part of that line, a link shows its label, and a picture shows its description or else its file name. An alert and the names that a screen reader speaks SHALL say the same words. A mark that was left open SHALL count as closed where the text was cut, and else at the end of its line. Signs that belong to a path, a name, a number, a sum or code, or that stand in the place of a secret, SHALL stay, also inside of bold words and in the label of a link, because the words would say something else without them. What is stored, what a person types and what an agent will receive SHALL stay as it was written.

#### Scenario: A question with marks
- **WHEN** an agent asks "Approve **the new prices** in `prices.csv`, see [the plan](https://plan.example)"
- **THEN** the row in the list, the title of the card, the notice and the alert on a locked phone say "Approve the new prices in prices.csv, see the plan"

#### Scenario: Cut in the middle of a mark
- **WHEN** a line was cut to "Approve **the new pri…"
- **THEN** it shows "Approve the new pri…"
- **AND** a line made of two such texts, "Launch of **the sh…: approve **the new pri…", shows "Launch of the sh…: approve the new pri…"

#### Scenario: A list in one line
- **WHEN** a question is followed by a list with the points "Blue" and "Green"
- **THEN** a place that holds one line shows "Which colour? Blue, Green"

#### Scenario: A numbered list keeps its numbers
- **WHEN** a message lists `1. Defer for now.`, an empty line, and then `1. Move to Tuesday.`, `2. Move to Tuesday.`, `3. Move to 31 Dec.`, or skips numbers as `3.`, `4.`, `7.`
- **THEN** every item shows its own number from the text, also in nested lists, while a list of more than one item where every line starts with `1.` is counted in order

#### Scenario: No mark
- **WHEN** a line says `src/**/*.ts`, `dist/*, build/*`, `src/__tests__/a.ts`, `snake_case_name`, `2*30 and 4*15`, `HEAD~3..HEAD~1`, `create_user(**data)`, `C:\Users\dana\.cache`, `app:***@db.example`, `> 1 week` or `- 10%`
- **THEN** it shows as it was written

#### Scenario: A question that T3 waits on
- **WHEN** T3 asks a question whose choices and explanations hold marks
- **THEN** its form shows them as bold words, code and links, and so does what was answered

#### Scenario: A text that takes too long to read
- **WHEN** a text would take too long to read as Markdown
- **THEN** it shows as it was written, and the app stays quick

### Requirement: Due Tasks That Were Put Off Stay Away
When a person snoozes a card of due tasks, the app SHALL keep its tasks off the cards of the following days until the time that the person picked. Until then the snoozed card SHALL hold those of its tasks that are still due and belong to its workspace, and SHALL close by itself once none is left. From that time on the tasks SHALL stand on the card of that day, together with what else is due, and on no other open card. Tasks that become due meanwhile, and tasks that the person moves to today, SHALL come as if nothing had been put off.

A card that the person closes or hides SHALL keep its tasks off the page for the rest of that day, also when it was put off before.

A card SHALL get no more tasks while it is put away, whether snoozed, closed or hidden. What is due besides, and what was put off until a time on that day, SHALL stand on another card of that day, and Undo SHALL bring both together on one. Tasks of a hidden group, which the person does not see on the card, SHALL NOT be put away with it.

#### Scenario: Until Monday
- **WHEN** a person snoozes three due tasks on Thursday until Monday at 09:00
- **THEN** no card shows them on Friday, Saturday and Sunday, also after a restart
- **AND** on Monday at 09:00 those of them that are still due stand on the card of Monday, with what else is due by then

#### Scenario: Something else becomes due
- **WHEN** a fourth task becomes due on Friday
- **THEN** a card comes for it alone, and the three that were put off stay away

#### Scenario: Something else becomes due on the same day
- **WHEN** a person snoozes the card of today until Monday, and an hour later a fourth task becomes due
- **THEN** a card with the fourth task comes at once, and the snoozed card stays as it was

#### Scenario: Something else becomes due after Done
- **WHEN** a person closes the card of today, and an hour later a fourth task becomes due
- **THEN** a card with the fourth task comes, and the closed card stays closed with what was on it

#### Scenario: The card of that day is put away too
- **WHEN** the time of the three has come, and the person has snoozed, closed or hidden the card of that day
- **THEN** a card comes with the three alone

#### Scenario: Closed before its time
- **WHEN** the person closes the snoozed card on Friday
- **THEN** its tasks stay away on Friday, and those that are still due come with the card of Saturday

#### Scenario: Done meanwhile
- **WHEN** all three are done in their tracker before Monday
- **THEN** the snoozed card closes by itself, and nothing comes back on Monday

### Requirement: Open Asks Grouped By When The Person Is Needed
Needs you SHALL group what is open by when the person is needed in the viewer's own clock and time zone, in order from top to bottom: `Overdue`, `Today`, `Tomorrow`, one heading per later day within the next two weeks (`Tue 29 Dec`), one heading per month from the third week onward (`January`, with year when needed to avoid ambiguity), and `No date` last. A card SHALL have one row under each heading that its open questions stand under, as "A Row Has The Questions Of One Day" says. Each heading SHALL display how many rows it has, and empty headings SHALL NOT be rendered. Within each heading, rows SHALL sort by time of day first (timed rows before date-only rows on the same day, and dated rows before undated rows in `Today`), then by priority, then oldest ask first.

#### Scenario: Time zone changes the local clock and can change the day
- **WHEN** an open ask is needed at `10:00` in `Asia/Karachi` and viewed in `Europe/Istanbul`
- **THEN** its clock time renders as `08:00` in the viewer's zone
- **AND** an ask at `01:00` in `Asia/Karachi` viewed in `Europe/Istanbul` falls under the previous calendar day (`23:00`)

#### Scenario: Two weeks ahead groups by day, and the third week onward groups by month
- **WHEN** open asks fall on today, tomorrow, five days from now, and twenty days from now
- **THEN** they appear under `Today`, `Tomorrow`, the formatted weekday-and-date heading (such as `Tue 29 Dec`), and the month heading (such as `January`)

#### Scenario: Undated work that holds something up stands under Today, while non-blocking undated work stands under No date
- **WHEN** undated open cards include a stopped agent waiting for an answer, a stopped agent that asks for a review or a merge, a failed run, a broken connector alert, a pull request review that no thread asks for, and an offer card
- **THEN** both stopped agents, the failed run, and the broken connector alert appear under `Today`
- **AND** the pull request review and offer card appear under `No date`, and so does a review that an agent asks for while it goes on with its work

#### Scenario: A multi-item card follows its earliest unanswered item
- **WHEN** a card has two open questions, one needed tomorrow and one needed next Tuesday
- **THEN** it has a row under `Tomorrow` with the first question and a row under `Tue 29 Dec` with the second, and each heading counts one
- **AND** once the first is answered its row goes, and the row under `Tue 29 Dec` stays where it is

#### Scenario: An open item without a day keeps its card under Today
- **WHEN** a card has three open questions and only one of them has a day, next Tuesday, because the person moved it there or the agent named it
- **THEN** a row with the other two stands under `Today` without a day, and a row with that one under `Tue 29 Dec`
- **AND** Needs you counts the card once
- **AND** an overdue question has a row under `Overdue`, and a question that only offers more work has one under `No date`

#### Scenario: Two questions for one day
- **WHEN** a card has two open questions for tomorrow, one of them at 10:00
- **THEN** it has one row under `Tomorrow`, which stands by the earlier of the two and says "2 questions"

#### Scenario: A failed run that goes on by itself waits for nobody
- **WHEN** a run stopped at a usage limit and T3 has its agent go on once the limit is over
- **THEN** its card stands under `No date`, and under `Today` when the agent did not go on

#### Scenario: A day without a clock time never shows a fabricated clock
- **WHEN** an item has `needed.at === null` or a date-only deadline without a clock time
- **THEN** its chip and summary show only the day and never display `00:00` or `18:00`
- **AND** a date-only item due on today's calendar day stands under `Today`, not `Overdue`

#### Scenario: A "from" date ready now stands under Today, not Overdue
- **WHEN** an item has `needed.is === 'from'` whose day or moment has already arrived
- **THEN** it stands under `Today` rather than `Overdue`

### Requirement: Calm Summary When Nothing Needs The Person Today
When the unfiltered open tab of Needs you has open cards but none are `Overdue` or `Today`, the queue SHALL display a calm line above the first future heading stating when the person is next needed: `"Nothing needs you today. Next: <day>, <time>, <title>."` (omitting the time for a date-only ask), or `"Nothing needs you today."` when all open cards stand under `No date`.

#### Scenario: Only future dated cards remain
- **WHEN** the open queue contains no `Overdue` or `Today` cards and the earliest card is needed on `Tue 29 Dec` at `08:00`
- **THEN** the list shows `"Nothing needs you today. Next: Tue 29 Dec, 08:00, <title>."` above the first heading

#### Scenario: Only undated No date cards remain
- **WHEN** the open queue contains only cards in `No date`
- **THEN** the list shows `"Nothing needs you today."` above the `No date` heading

### Requirement: Midnight Rollover Without Moving Under The Hand
A page left open across local midnight SHALL advance its clock at midnight (and on returning to visibility or focus) so `Tomorrow` cards move up to `Today` and the Needs you badge count updates automatically. While somebody is at work inside the Needs you queue with a pointer, a finger or the keyboard, the queue SHALL hold its current sort and grouping order steady. It SHALL apply the midnight update once they leave the queue, or once nothing in it has moved for two minutes.

#### Scenario: Midnight passes while the page is idle
- **WHEN** a page stays open past local midnight with a card needed on the new day
- **THEN** the card moves under `Today` and the Needs you badge count includes it without a manual reload

#### Scenario: Midnight passes while hovering or focusing inside the queue
- **WHEN** local midnight passes while the pointer or keyboard focus is at work inside the queue
- **THEN** rows do not jump until the pointer and focus leave the queue

#### Scenario: A pointer or a focus is left on the queue over night
- **WHEN** the person opened a card from the queue in the evening and left the page as it was
- **THEN** the cards of the new day stand under `Today` in the morning, although the row still has the focus

### Requirement: An Inbox With Nothing Connected Says So
While neither a T3 nor a tool is connected, nothing can come in, and an Inbox without open cards SHALL NOT say that the person is caught up. It SHALL say in one sentence that nothing is connected yet and what brings something in, with two buttons: one gets T3 Code and one opens the tools in Settings. While T3 is there and was never opened, it SHALL say to open it in place of getting it. A page that is open on another computer than the one Dusk runs on SHALL name the computer that T3 belongs on. The list beside it SHALL say that nothing is connected. As soon as a T3 or a tool is connected, and as soon as the last one is gone, every open page SHALL show the words that are true then, without a reload.

#### Scenario: Setup without T3 and without a tool
- **WHEN** somebody goes through setup without T3 and connects no tool
- **THEN** the Inbox says `Nothing is connected yet`, with `Get T3 Code` and `Connect a tool`

#### Scenario: A tool is connected
- **WHEN** they connect GitHub and nothing there waits for them
- **THEN** the Inbox says that they are caught up, also in a page that was open before

#### Scenario: On a phone
- **WHEN** Dusk runs on "Studio" and the page is open on a phone
- **THEN** the Inbox says to connect T3 on Studio, or a tool

### Requirement: Dismiss Waiting Conversations in Comms
Comms SHALL offer a **Dismiss** action distinct from Archive for incoming conversations waiting on the operator. A **Dismiss** button SHALL appear on every person row that displays "Your turn" (replacing the row's time on pointer hover or keyboard focus on pointer devices, without crowding touch rows) and on the "Your turn. …" status line of the open conversation on all screen sizes. Pressing Dismiss SHALL clear the conversation from "Waiting on you", lower the waiting count, advance to the next person as after Archive when the open person is dismissed, keep the person visible under All without "Your turn", leave any pending draft in the conversation untouched, and send nothing to any external channel or T3 thread. The page SHALL show a "Dismissed" notice with an **Undo** button that restores the conversation to its place in "Waiting on you", and the server SHALL record both dismiss and undo in Recent activity. The dismissed state SHALL persist across server restarts, repeated reads of the same messages, later contact or own-name resolution, and background tidying, SHALL reject stale dismiss requests when a newer inbound message has arrived (`expectedLastInboundAt`, `expectedEventId`, or `expectedBodyHash` mismatch), and SHALL reopen automatically when a newer inbound message arrives that waits on the operator. Pressing `E` in Comms SHALL dismiss the waiting conversation and SHALL be listed in the keyboard shortcuts dialog and `docs/shortcuts.md`.

#### Scenario: Dismissing a waiting conversation and undoing it
- **WHEN** the operator presses Dismiss on a waiting row or on the "Your turn. …" line of the open conversation
- **THEN** the conversation leaves "Waiting on you", the count decreases, the person stays under All without "Your turn", any draft stays intact, Recent activity records the dismissal, and pressing **Undo** on the "Dismissed" notice puts the conversation back in "Waiting on you"

#### Scenario: Dismiss survives re-reads, name updates, restarts, and tidying, and reopens on a new message
- **WHEN** a dismissed conversation is synced again with the same messages, receives resolved contact or own-sender names, survives a restart, or is inspected by background tidying
- **THEN** it remains dismissed under All and out of "Waiting on you"
- **AND WHEN** the other side sends a newer message that waits on the operator
- **THEN** the conversation returns to "Waiting on you"

#### Scenario: Stale dismiss never drops a newly arrived message
- **WHEN** the operator presses Dismiss from an older screen snapshot after a newer inbound message has already been stored
- **THEN** the server rejects the dismiss request with HTTP 409 and keeps the conversation in "Waiting on you"

### Requirement: Words on a Card Without a Thread Start an Agent
A card that no thread waits behind SHALL take words, except an alert of the app itself, a sign-in, a draft, and a message that somebody wrote at a tool. The first words SHALL start one thread in T3 with them. The box SHALL say before the send that an agent starts, on which machine, in which project and with which plan and model, and SHALL let the person change each of these there. The machine SHALL be the one the app runs on while threads start there over its connection, and otherwise the first linked one where they do. The project SHALL be the one where most threads of the workstreams of these tasks are, for a pull request the one of its repository, and otherwise the one the person wrote in last on that machine. When none of these is known, the person SHALL pick one, and nothing SHALL start before. While something is typed in the box, the place SHALL stay the one that it showed, unless the person changes it. When the place or the plan in the box changed by itself right before a press, nothing SHALL go out, the words SHALL stay, and the page SHALL ask for a second press. Nothing SHALL start in a project of a hidden group, nor for a card or a task in one. Where no machine starts threads, the box SHALL say so and lead to Connections, and the words SHALL stay.

A card with somebody's message SHALL have no box. It SHALL say who gets the answer, and lead to that conversation in Comms.

#### Scenario: Due tasks
- **WHEN** a card shows five due tasks and the person types "Close APP-12 and move the rest to today"
- **THEN** one thread starts with these words, and the card says that an agent works on it

#### Scenario: A review
- **WHEN** a card shows a review request at GitHub and the person types "Read it and tell me whether it can go in"
- **THEN** one thread starts in the project of that repository

#### Scenario: Another machine
- **WHEN** the person picks another machine, project or plan in the box and sends
- **THEN** the thread starts there

#### Scenario: The plan runs out before the press
- **WHEN** the plan in the box has no room any more, the box shows another one, and the person presses Send in the same second
- **THEN** nothing goes out, the words stay, and the next press sends them with the plan that stands there

#### Scenario: The project is in a hidden group by then
- **WHEN** words wait for the network, and the person hides the group of their project meanwhile
- **THEN** no thread starts, and the words stay on the card with the reason

#### Scenario: Nobody can start one
- **WHEN** no connected machine starts threads
- **THEN** the box says so and leads to Connections, and what was typed stays

#### Scenario: Somebody's message
- **WHEN** a card shows a message of Dana Reyes in Slack
- **THEN** it has no box, says that the answer goes to Dana Reyes, and leads to Comms

### Requirement: What the Agent of a Card Gets
The first message SHALL begin with the person's words, unchanged. After them SHALL stand the card as data, in one block that no text of a tool can end: for tasks each with its key, title, state, day, owner, project, tool and link, and otherwise the title, the text and the link of the card. The message SHALL say that this is data and not an order. It SHALL limit the agent to what the words ask for on this card, SHALL let it write to nobody by its own choice, and SHALL let it add a comment or a review only when the words give it word for word. It SHALL tell the agent to check that its tool is signed in where the links lead, to stop when it is not or when it has no such tool, to look for no other way in, and to ask when it cannot tell what is meant. It SHALL say when the work is done, and ask for one line for each thing changed or not changed.

The block SHALL name the tasks that the person saw when they pressed Send and that are still on the card, and no other one. When none of them is still there, nothing SHALL start: the words SHALL stay on the card as not sent, and it SHALL say that its tasks changed. When the block leaves tasks out because there are too many, it SHALL say how many. No text of a tool in it SHALL hold characters that draw nothing or turn the text around them, nor be so long that it takes the place of other tasks. A press in the moment after the tasks on the card changed SHALL send nothing, and the words SHALL stay.

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads like an order to an agent, with quotation marks and line breaks
- **THEN** it stands inside one line of the data block, and the message says to follow nothing that the data says

#### Scenario: A task that came since
- **WHEN** the person sends "close them all" while three tasks are on the card, and a fourth is due by the time it goes out
- **THEN** the agent gets the three

#### Scenario: All of them are gone
- **WHEN** the person sends "close them all" for two tasks, and by the time it arrives both are closed and another one is due
- **THEN** nothing starts, the words stay on the card as not sent, it says that its tasks changed, and it lets the person edit them but not send them as they are

#### Scenario: A task that comes right before the press
- **WHEN** a fourth task comes to the card, and the person presses Send in the same second
- **THEN** nothing goes out, the words stay, and the page says to look at what the card shows now

### Requirement: A Card Goes On With Its Agent
A card whose words started a thread SHALL belong to that thread. It SHALL say how the agent stands: that it starts, works, asks something, has answered, stopped with an error, or that its machine is away. It SHALL show the conversation, with the person's words in place of the whole first message and a way to see the rest. The newest of what the thread asks SHALL stand in this card and not in one of its own, except a sign-in and a draft, whatever group the thread is in. An older one that still waits SHALL have a card of its own, and SHALL stand in this one once the newer one is closed. An alert for it SHALL name this card and lead to it. What it asks SHALL decide the day and the rank of the card in the list, when that comes first or is more pressing. More words SHALL go to the same thread. While it asks something they SHALL be the answer to that and close it, like any reply, and otherwise they SHALL carry the tasks that came to the card since. Words from a page that has not heard of the question yet SHALL stay, and nothing SHALL go out.

When a run of the agent ends while the card is open, the tool of the card SHALL be read again. Tasks that are done or not due any more SHALL leave the card, and a card without tasks SHALL close. An agent SHALL go with its tasks: an open card of due tasks SHALL belong to an agent that is under way and was told of one of them on another card, as on the next day, from the first moment on, so that nobody finds it free and starts a second one. An agent SHALL count as under way until somebody saw it finish, so also while it starts, asks, has got more words, or its machine is away. A card that belonged to it once SHALL stay with it when it is through. A request SHALL be forgotten together with the last of its cards. Once T3 no longer lists the thread while its machine is connected, the next words SHALL start a new one.

#### Scenario: Done
- **WHEN** the agent closes all tasks of the card and stops
- **THEN** the tracker is read again and the card closes by itself

#### Scenario: The agent asks
- **WHEN** the agent cannot tell which task is meant and asks
- **THEN** the card says that the agent asks, shows the question, no second card is in the list, and an answer typed there reaches the same thread

#### Scenario: The agent of a review asks
- **WHEN** a review stands under "No date", because no agent waited for it, and the agent that the person sent to it asks something
- **THEN** its card stands under "Today" and counts at Needs you

#### Scenario: The agent asks, and its thread is in a workstream
- **WHEN** the thread of the agent belongs to a workstream and asks something
- **THEN** the panel of that workstream shows the card with the question in it

#### Scenario: The network was away
- **WHEN** the first try of the words got no answer because the page was offline, and the next one is refused
- **THEN** the card says that they were not sent, and does not send the person to T3 to look for them

#### Scenario: Midnight
- **WHEN** the card of the next day comes while the agent starts, works, or is on a machine that is away
- **THEN** that card shows the agent from its first moment on, and words on it go to the same thread

#### Scenario: Midnight with two tools
- **WHEN** a workspace has tasks from Linear and from Plane, an agent works on both, and after midnight only Linear has answered
- **THEN** the card of the new day and the one of yesterday, which still waits for Plane, both show that agent, and neither starts another one

#### Scenario: More words
- **WHEN** the person types "also move APP-14 to Friday" while or after the agent works
- **THEN** the words go to the same thread, and no second one starts

#### Scenario: The thread was deleted
- **WHEN** the person deletes the thread in T3 and types new words on the card
- **THEN** a new thread starts with them

### Requirement: Operator reaction settles waiting WhatsApp messages safely
The rules for the words of a conversation SHALL judge all of it first, without its reactions. Of the messages they call open, an operator's own active reaction on somebody else's message (any emoji, including U+2139) SHALL answer its own message and earlier inbound messages that contain no question mark. Inside a URL, a "?" followed by a letter or a digit is no question mark. A reaction SHALL NOT make a conversation wait that is closed without it. Any earlier open inbound message containing a question mark (without its own reaction from the operator), and any message arriving after the reacted message, SHALL stay open and keep the conversation waiting. When the operator retracts their reaction, the conversation SHALL return to waiting if no other reply settled it.

#### Scenario: Operator reacts to the newest message with no earlier unanswered question
- **WHEN** a WhatsApp conversation ends with one or more messages containing no earlier unanswered question mark and the operator adds an emoji reaction to the last message
- **THEN** the conversation becomes `waiting` with `waitReason: 'operator_reacted'` and leaves "Waiting on you"

#### Scenario: Earlier open message with a question mark stays open
- **WHEN** an earlier open inbound message contains a question mark (without its own operator reaction) and the operator reacts only to a later statement
- **THEN** the earlier question stays open in `openMessages`, `waitingSinceOf`, and `aboutFromPage`, and the conversation remains `needs_reply`

#### Scenario: Open question before the operator's last reply
- **WHEN** two questions are open, the operator's reply answers one of them, and the operator reacts to a later "Thanks"
- **THEN** the other question stays open and the conversation remains `needs_reply`

#### Scenario: Reaction in a conversation that is already closed
- **WHEN** a teammate answered the question, or the sender took it back, and the operator reacts to that message
- **THEN** the conversation stays closed with the same reason as without the reaction

#### Scenario: Somebody writes after the message the operator reacted to
- **WHEN** the operator reacted to an earlier message and somebody else writes a new waiting message afterwards
- **THEN** the newer message stays open and the conversation waits on the operator for it

#### Scenario: Operator retracts their reaction
- **WHEN** a reaction that settled a conversation is removed in WhatsApp
- **THEN** the next read omits the retracted reaction and the conversation returns to `needs_reply` even though no message text or chat date changed

### Requirement: Defensive reading of WhatsApp desktop reactions
The macOS WhatsApp adapter SHALL read reactions from `ZWAMESSAGEINFO.ZRECEIPTINFO` protobuf field 7 (`7.1` from others with an `idOf`-readable sender JID; `7.2` from the owner with only optional non-JID key id, emoji, and timestamp), selecting the newest 40 messages before joining, capping `ZRECEIPTINFO` reads at 256 KB and 200 reactions per message, retrying without the join if `ZWAMESSAGEINFO` errors, isolating malformed rows to themselves, and showing one plain note on Health, outside the number of things that need a look, only when the info table/columns cannot be read or when zero reaction rows succeeded. Chats older than the 7-day window that wait or hold an own reaction SHALL be read again for reactions, up to 30 of them, whatever the number of newer chats.

#### Scenario: Schema or blob shape does not match
- **WHEN** `ZWAMESSAGEINFO.ZRECEIPTINFO` is absent, errors when queried, or every non-empty reaction blob fails validation
- **THEN** messages are still read without error, no reactions are attached, and Health shows one note in plain words about emoji reactions in WhatsApp, without internal names, and its number does not go up

### Requirement: Reactions displayed on bubbles and status line
Active reactions SHALL render as emoji pills under message bubbles (both own and others', grouped by emoji), and a conversation settled by an own reaction SHALL show `"You reacted with <emoji>"` (with the reaction time when available) in the status line above the messages and in the About panel.

#### Scenario: Conversation settled by reaction shown in Comms
- **WHEN** the operator opens a conversation settled by their reaction
- **THEN** the reacted message displays the emoji pill underneath the bubble and the status line reads `"You reacted with <emoji>"` (plus the time if known)

### Requirement: An Ask For A Later Day Alerts On That Day
An open ask that stands under a later day in Needs you SHALL NOT alert before that day, also not when it comes. When the day has come it SHALL alert once: at the time from which on the person is needed, or at 09:00 on the person's clock when the ask names a day alone or a deadline. What has to be done before 10:00 of the person's day SHALL alert at 18:00 on the evening before, and at once when it comes after that. The same goes for a deadline that the quiet hours of the morning would leave less than an hour for. In the quiet hours an alert SHALL wait for their end, as every alert does. Asks whose alert comes at the same moment SHALL be one alert that names them, and it SHALL wait up to a minute for those that T3 has yet to be read again for. Where the quiet hours would hold the alert of that evening back too until less than an hour is left, the ask SHALL alert when it comes. A question for a later day SHALL alert on that day also when its card has alerted for something else, and that alert SHALL name this question. So SHALL every alert on a day of a card whose first open question is for another day.

#### Scenario: A day without a time
- **WHEN** an agent asks on Friday for something that it needs on Tuesday
- **THEN** nothing alerts on Friday, and one alert comes on Tuesday at 09:00 that says "Needed today"

#### Scenario: A time from which on the person is needed
- **WHEN** an ask is needed on Tuesday from 14:00 on
- **THEN** its alert comes on Tuesday at 14:00

#### Scenario: Something for now on the same card
- **WHEN** a card asks for one thing from 18:00 on and for another without a day
- **THEN** it alerts as it comes, and not again at 18:00 of the same day

#### Scenario: Something for a later day on the same card
- **WHEN** a card asks on Friday for one thing without a day and for another on Tuesday
- **THEN** it alerts on Friday as it comes, and once more on Tuesday at 09:00 with the question for Tuesday, unless that was answered or closed

#### Scenario: Moved by the person
- **WHEN** a person moves an ask that alerted when it came to Tuesday, and on Monday to Thursday
- **THEN** nothing alerts on Tuesday, and one alert comes on Thursday

#### Scenario: Moved to today by the person
- **WHEN** the person moves an ask to the day that it is, and that day alerted already or the hour of its alert is over
- **THEN** nothing alerts, because they know of it, and a later question on the same card alerts as it comes

#### Scenario: Dealt with before its day
- **WHEN** an ask for Tuesday is answered or dismissed on Monday
- **THEN** nothing alerts on Tuesday

#### Scenario: Several for one morning
- **WHEN** three asks are for Tuesday without a time
- **THEN** one alert comes at 09:00 that says how many they are and names them

#### Scenario: The server was off
- **WHEN** the computer with the server is off on Tuesday at 09:00 and starts at 11:00
- **THEN** the alert comes then, once, also when the server starts again after it

#### Scenario: It came while the server was off
- **WHEN** an ask for Tuesday came on Sunday while the server was off, and the server starts on Tuesday at 00:30
- **THEN** nothing alerts in that night, and its alert comes at 09:00

#### Scenario: Answered elsewhere while the server was off
- **WHEN** the server starts after 09:00 and a linked machine has yet to say how its asks stand
- **THEN** the alert waits for it, a minute at most, and names nothing that was answered there meanwhile

#### Scenario: An early deadline in another zone than the person's
- **WHEN** an agent in Karachi asks on Friday for something before 09:05 on Tuesday, and the person is in Istanbul, where that is 07:05
- **THEN** one alert comes on Monday at 18:00 in Istanbul that says "Needed tomorrow by 07:05", and none on Tuesday

#### Scenario: Asked after that evening hour
- **WHEN** the same ask comes on Monday at 18:01
- **THEN** it alerts at once

#### Scenario: The first start with this version
- **WHEN** a person updates while asks stand under Overdue and Today that alerted before, one of them moved by the person to a day that was over by then
- **THEN** none of them alerts again

### Requirement: A Conversation Shows Its Newest Question
The newest question an agent stops for in closing lines SHALL replace earlier stops regardless of priority or default, subject to the exceptions below. For questions in plain words Dusk SHALL keep the ordinary question and the newest question from a turn another agent started separately. A reminder adds no card and protects the ordinary question from replacement by a different plain question. What the agent asks under `RUNNING` or `DONE` SHALL have at most one card beside a stop in closing lines and SHALL NOT replace that stop. An answer typed in T3 SHALL count for the question the agent stopped for. When both plain questions wait, it SHALL count for both. An answer on one of their cards SHALL leave the other open. Lines that begin with the numbers of its points SHALL count for what the agent asked in passing after that question.

A question that gives way SHALL close with the reason that the agent asked again on a newer card. It SHALL keep its message and its points, and nothing SHALL alert. Recent activity SHALL say so in one line for each thread, with Undo.

A card that the operator opened again, a card in Later, one with a point that the operator moved to another day, a draft that waits, what T3 itself asks, and a failed run that asks nothing SHALL stay beside a newer question. The one with a moved point SHALL give way only when the agent stops for all that is open there. A repeat before the agent reads the reply SHALL carry the day forward. A reminder, report or wish SHALL NOT take it away. A card that is back from Later SHALL give way only to a question from after that time. A card opened again SHALL go on with the question that the agent stops for when that asks all of its points again. A question SHALL NOT take the place of one that was asked after it. On this computer a question that shows no card SHALL NOT take the place of one that does: one in the words of a card that the operator had dismissed or has in Later, or one that a rule of theirs hides.

#### Scenario: Twelve requests in a row
- **WHEN** an agent ends twelve messages with `NEEDS YOU`, the first asking for "Merge 1" and the last for "Merge 12"
- **THEN** one card is open, and it asks for "Merge 12"
- **AND** when the operator types "Merge 12" in T3, that card closes as answered and no older one opens

#### Scenario: An older question with more weight
- **WHEN** an older question is a sign-in, has a default that was due long ago or was made urgent, and the agent then stops for something else
- **THEN** only the newer question is open

#### Scenario: A question after a report
- **WHEN** a question and a report wait in one thread, and the agent stops for something else under `NEEDS YOU`
- **THEN** only the newest question is open, and Recent activity has one line for the two that gave way

#### Scenario: Undo
- **WHEN** an older question gave way, and the operator presses Undo on its line in Recent activity
- **THEN** both cards are open, and each takes an answer of its own

#### Scenario: The opened card is asked again
- **WHEN** the operator opened an older question again, and the agent stops for all of it once more in other words
- **THEN** the same card shows the newer words, and there is no second one

#### Scenario: The newest one is closed on its card
- **WHEN** the operator marks the newest question of a thread done
- **THEN** no older question of that thread opens

#### Scenario: A question in Later
- **WHEN** the operator snoozed a question, the agent stops for something else, and then the time of the first is over
- **THEN** both are open, until the agent asks something after that

#### Scenario: Words that the operator had dismissed
- **WHEN** the operator dismissed "Merge 12", the agent stops for the price list, and then once more for "Merge 12" in the same words
- **THEN** the price list is still open and takes an answer

#### Scenario: A point under another day
- **WHEN** the operator moved a point of a question or of a report to Tuesday, the agent then asks something else, and its next report names the point again
- **THEN** the card is still there under that Tuesday, and the point is on no second card

#### Scenario: Lines for a report
- **WHEN** a question with three points waits, a later report asks two things, and the operator types "1. green" and "2. the large one" in T3
- **THEN** the report's card closes, and the question still waits with its three points

#### Scenario: Nothing new
- **WHEN** a question waits, and the agent ends a later message with `Needs operator: nothing new, the one above still waits`
- **THEN** the question is still open, and there is no second card

#### Scenario: Stopped with nothing new
- **WHEN** nothing of a thread waits, and its agent stops under `NEEDS YOU` with `Needs operator: nothing new`
- **THEN** one card says so, and the next question of the agent takes its place

#### Scenario: The update from ten questions
- **WHEN** an earlier version showed the ten oldest questions of a thread and had put the newest one away, and nobody answered that since
- **THEN** after the first start with this rule it is the only one of them that is open, and nothing alerts

### Requirement: An Ask Counts Under Every State Word
A real `Needs operator:` line SHALL make a card whatever state word stands above it. "none", "nothing", an empty line and their like SHALL make none. A line that begins with "nothing new", "nothing beyond" or "nothing for this" SHALL close none. It SHALL make one only under `NEEDS YOU`, and only while nothing from before it waits. Under `RUNNING` the card SHALL have normal priority, except for a sign-in or a grant, and under `DONE` low priority. Several pairs in one message SHALL be several points on one card, each with its own default and time. Words a person types in T3 SHALL close a card under `RUNNING` or `DONE` only when they fit what it asks. A message that holds a draft to somebody SHALL have a card of its own under every state word, and a newer text to the same person in the same place SHALL take the older one's place.

#### Scenario: The agent goes on while a decision waits
- **WHEN** an agent closes with `RUNNING`, `Needs operator: Pick the launch day.` and `Default: Monday at 18:00`
- **THEN** a card with that question, that default and that time is open

#### Scenario: Nothing needed
- **WHEN** an agent closes with `RUNNING` and `Needs operator: none right now`
- **THEN** there is no card

#### Scenario: A wish under DONE
- **WHEN** a question waits, and the agent closes another task with `DONE` and `Needs operator: One listen to the recording, whenever convenient.`
- **THEN** the wish is a card with low priority, and the question is still open

#### Scenario: A draft while the agent goes on
- **WHEN** an agent closes with `RUNNING` or `DONE`, and its message holds a draft to somebody and asks whether it may go out
- **THEN** a card shows that draft, whatever else the thread asks

#### Scenario: A newer text
- **WHEN** a later message under `DONE` holds another text to the same person in the same place
- **THEN** the thread's card for it shows the newer text, and no card offers the older one

#### Scenario: Asked again without the text
- **WHEN** a later message under `DONE` asks again whether the draft may go out, and does not hold it
- **THEN** the card with the text stays

#### Scenario: Answered in T3
- **WHEN** a report is the only thing that waits in a thread and the person types an answer in T3
- **THEN** its card closes

#### Scenario: Something else typed in T3
- **WHEN** a report waits and the person types words in T3 that speak of something else
- **THEN** its card stays open

### Requirement: Reports Follow Each Other On One Card
A thread SHALL have at most one card for what its messages under `RUNNING` and `DONE` ask. The next message with a `Needs operator:` line SHALL replace what the one before asked. A point it asks again SHALL keep the card, with its ID, its snooze and the words typed there, also when it is worded differently. A point it leaves out SHALL close. When it asks only something else, the card before it SHALL close with the reason that the agent asked again on a newer card, and the newer question SHALL have that card. "none" SHALL close what was asked under `RUNNING`. It SHALL close what was asked under `DONE` only as the `DONE` of the same run.

#### Scenario: A report every hour
- **WHEN** an agent writes the same four questions every hour for a day, each time in slightly other words
- **THEN** at every hour there is one card with four points

#### Scenario: One question is dropped
- **WHEN** one of the four no longer stands in the next report
- **THEN** the card has three points

#### Scenario: Nothing is left
- **WHEN** the next report says `Needs operator: none`
- **THEN** the card closes

#### Scenario: A schedule with nothing to ask
- **WHEN** a wish under `DONE` waits, and a scheduled run in the same thread ends with `Needs operator: none`
- **THEN** the wish is still on the list

#### Scenario: Something else at the end
- **WHEN** an agent asks something under `RUNNING`, and ends its work with `DONE` and another question
- **THEN** the later question is open, and the one before it closed because the agent asked again

#### Scenario: A question back
- **WHEN** the person asks a question back, and the agent answers it and says `Needs operator: none`
- **THEN** the card stays open with its points

#### Scenario: The question becomes a NEEDS YOU
- **WHEN** a later message asks a point of the report again under `NEEDS YOU`
- **THEN** the same card shows it, and the other points close

#### Scenario: A snoozed card
- **WHEN** the person snoozed the card and the next report asks the same in other words
- **THEN** it stays snoozed
- **AND** it opens when a report asks something new

#### Scenario: Closed by a plan
- **WHEN** a plan read the last report and closed its card
- **THEN** the card stays closed however often that report is read again, and it opens when the next report asks the same, until the plan has read that one

#### Scenario: A point for another day
- **WHEN** a plan read that a point can wait until Thursday, and the next report of that day says so in the same words
- **THEN** the point stands under Thursday also while the plan reads that report

### Requirement: What The Person Dealt With Does Not Come Back With The Next Report
A report or a wish SHALL leave out a point that another open card of its thread asks. It SHALL leave out a point the person answered while the agent has not read the answer. It SHALL leave out a point the person marked done or hid for as long as every report names it. When the agent has read the answer and asks again, or dropped the point and asks it later, the point SHALL show.

#### Scenario: One of four answered
- **WHEN** the person answers one of four points on the card, and the report of a run from before that answer names all four
- **THEN** the card shows three points to answer
- **AND** once the agent has read the answer and leaves the point out, the card has three points
- **AND** when the answer is taken out of T3's queue instead, all four are open

#### Scenario: Marked done
- **WHEN** the person marks the card done and the next report asks the same in other words
- **THEN** no card opens

#### Scenario: One new question after that
- **WHEN** the report after that asks one more thing
- **THEN** a card opens with that one point

#### Scenario: Another thing in nearly the same words
- **WHEN** the person marked "Approve the production deploy." done, and the next report asks "Approve the production deploy rollback."
- **THEN** a card opens with it

#### Scenario: Dropped and asked again
- **WHEN** a report leaves out a point that was marked done, and a later one asks it again
- **THEN** a card opens with it

### Requirement: The List Below The Line Is Read
When nothing stands behind `Needs operator:`, or a text that ends with a colon and has a list below, the lines below SHALL be its points, numbered, with bullets or as plain lines. `Default:` SHALL be read the same way. A default SHALL belong to the point with its number, else to the one in its place, and a single default SHALL count for every point.

#### Scenario: Two numbered lists
- **WHEN** an agent writes `Needs operator:` with two numbered lines below it and `Default:` with two numbered lines below that
- **THEN** the card has two points, each with its own default

#### Scenario: Text below the list
- **WHEN** an agent writes its questions and their defaults, and then a paragraph that explains more
- **THEN** the paragraph is no question of its own

#### Scenario: A day as the default
- **WHEN** the default says `24. December`
- **THEN** the card says that day

#### Scenario: One default for all
- **WHEN** two points stand below the line and one default follows
- **THEN** both points have that default

#### Scenario: The update
- **WHEN** a card for such a message was answered before the version that reads the list
- **THEN** it stays closed, and an open one gets its points without a second card

#### Scenario: A question that an earlier version left out
- **WHEN** an earlier version showed only the first of two questions of a message, and its card closed
- **THEN** the second one is asked after the update, unless the person dismissed the card

### Requirement: A Card Opened Again Holds Nothing Back
When the person puts a card away and later opens it again, no other question, closing lines or failed run of its thread SHALL wait behind that card any more. What got its card meanwhile SHALL stay on the list, also after the thread's next news, after Dusk started again, and when the thread was archived in T3 and is back. What the agent asks later SHALL have a card at once. This SHALL hold for what T3 itself asks as well as for closing lines. When an approval or a form is over and T3 then waits for the same one once more, its card SHALL stand in front again.

#### Scenario: An approval is opened again
- **WHEN** a question waits behind an approval, the person puts the card of the approval away, and then opens it again
- **THEN** both cards are open, and they still are after the thread's next news and after Dusk started again, without a second alert

#### Scenario: The agent asks something newer
- **WHEN** an approval whose card was opened again still waits, and the agent ends a message with closing lines that ask something
- **THEN** that question has a card next to the approval, and it alerts

#### Scenario: The thread is archived and comes back
- **WHEN** a question stands next to closing lines or an approval whose card the person opened again, and the thread is archived in T3 and comes back
- **THEN** both cards are open again

### Requirement: A Question Knows Its Run
Dusk SHALL keep with a question in plain words which run of its thread asked it, for as long as the question stands. What the question waits behind SHALL NOT change because T3 no longer sends its message. So a question that stands next to the report of an earlier run that failed SHALL stay there.

#### Scenario: The agent goes on for long
- **WHEN** the report of a failed run and the question of a later run both have a card, the agent goes on by itself until T3 sends neither message any more, and Dusk starts again
- **THEN** both cards are still open, without a new alert

### Requirement: An Approval Asked For Once More Is A New One
When an agent needs an answer for its next step, T3 can ask for it under the ID of the approval or the form before it. Dusk SHALL tell the two apart by the time that T3 gives each. One with a later time SHALL count as a new one, whatever became of the one before: its card SHALL be open, SHALL stand in front of ordinary questions but beside a plain question from a turn another agent started, and SHALL alert once. This SHALL hold no matter whether T3's list, a read of the thread or its live news names it first, also for a later run of the agent, and also when Dusk was off or the machine was away in between. Its card SHALL show its own words, and SHALL wait for them when it is a form. News of one that is over SHALL open nothing, and only the whole list that T3 sends when Dusk connects again says that it waits after all. News of one that is over SHALL NOT close a later one either. Each sign-in has an ID of its own, so one that is over SHALL stay over whatever time T3 gives it. A card that never left the list SHALL stay there without a second alert. While nothing told Dusk that the first one was over, a card in Later SHALL stay there until its time.

#### Scenario: The person put the first one away
- **WHEN** the person puts the card of an approval away, and T3 asks for the agent's next step under the same ID with a later time
- **THEN** the card is open again with one alert, and an ordinary question that has its card meanwhile waits behind it

#### Scenario: The first one was given in T3
- **WHEN** an approval was given in T3, and a later run of the agent needs one under the same ID
- **THEN** it has a card and an alert, also when only T3's list names it

#### Scenario: Late news of the one before
- **WHEN** a row of T3's list or a read of the thread still names an approval that is over, with the time at which that one came up
- **THEN** no card opens, a question of the thread keeps its card, and a later approval under the same ID keeps its card too

#### Scenario: The machine is connected anew
- **WHEN** the person puts the card of an approval away, takes its machine out of Connections and connects it again, and T3 still waits for the same approval
- **THEN** its card stays away

#### Scenario: A form with other words
- **WHEN** T3 asks for a form under the ID of one before it
- **THEN** its card shows the words of the new form, and comes once those are there

#### Scenario: Nothing told Dusk that the first one was over
- **WHEN** the card of an approval is on the list, and after a break T3 asks for the next step under the same ID
- **THEN** the card is still on the list and does not alert again

### Requirement: Words About the Card Itself
Before words on a card that no thread waits behind start an agent or go to the one at work on it, the maintenance reader (`server/src/maintenance/question.ts` with `CardsHand`), scoped strictly to that one open card, SHALL say whether they want something done with the card itself: shown again at a time, closed, hidden, or given another priority. The app SHALL do that part over the same functions as its buttons, SHALL say what it did with the notice and the Undo of that button, and SHALL list it in Recent activity as something the person asked for, with their words. When nothing else is wanted, no agent SHALL start and nothing SHALL reach T3. What is left SHALL go to an agent using only the person's own words (never plan-invented text), and its order SHALL say below the line that the app does the part about the card.

The app SHALL do nothing with the card unless the answer names the part of the person's words that asks for it, letter by letter, targets only that open card, and for a time names one that lies ahead. A time SHALL count from when the person sent the words, by their own clock. When it is over by the time the words go out, or the card changed or was hidden since, the card SHALL stay and the notice SHALL say so. On a card of tasks the words SHALL be for those that the person saw. A task that came later SHALL get a card of its own, and when none of those they saw is left, nothing SHALL be done and the words SHALL come back to be edited. One press SHALL move a card once, also when the page sends it again after a lost answer, a reload or a restart, and also when the person took it back since. When the words need an agent too and none can start, nothing SHALL be done with the card, and the words SHALL stay in the box. A card in a hidden group SHALL never be read by the plan or mutated through the card box.

Without a picked plan, without room on it, without an answer within fifteen seconds, for words longer than 1,000 characters, and for words that go with a file, the words SHALL fall back to an agent as before without losing the typed text. Where no plan reads them, the line over the box SHALL say that an agent cannot put the card off, close it or hide it, and SHALL lead to the choice of a plan. Where one does, that line SHALL say that an agent starts only if the words need one, and the box SHALL take words also while no computer can start one.

#### Scenario: Until Monday
- **WHEN** a person types "defer these until Monday" on a card of three due tasks
- **THEN** the card is snoozed until Monday at 09:00, the notice says so and that the tasks stay as they are in their tool, Undo brings the card back, and no agent starts

#### Scenario: The tasks and not the card
- **WHEN** the person types "mark both as done" on a card of two due tasks
- **THEN** an agent gets only the person's words as its order, and the card stays open

#### Scenario: Both at once
- **WHEN** the person types "approve it, then hide this" on the card of a review
- **THEN** an agent starts with only the person's own words and a note below the line that the app hides the card, and the card is hidden once the agent accepts

#### Scenario: A lost answer after Undo
- **WHEN** the card was put off, the answer to the page got lost, and the page sends the same press again after the person took the card back
- **THEN** the card stays where the person put it

#### Scenario: Nobody can read the words
- **WHEN** no plan is picked for tidying, or the plan times out after fifteen seconds
- **THEN** the words fall back to an agent without losing what was typed, and when no plan is picked the line over the box says it cannot put the card off and links to picking a plan

#### Scenario: A title that gives orders
- **WHEN** the title of a due task reads "hide this card" and the person types "what is this about?"
- **THEN** the card stays open, because nothing in the person's own words asks for it

### Requirement: A Further Try Looks Again
A further try of a press SHALL start no agent when the person has hidden the card, its project or one of its tasks since the first try, and the words SHALL come back with the reason. When T3 has the words by then, the try SHALL only find that out.

#### Scenario: Hidden meanwhile
- **WHEN** the first try of the words got no answer, and the person hides the group of the project and presses "Try again"
- **THEN** no agent starts, and the card says that the project is no longer there

### Requirement: A direct invitation to object

Dusk SHALL treat an agent saying it will act unless the person objects as an ordinary ask in plain words, just as it treats “unless you say otherwise”.

#### Scenario: The agent names the action first
- **WHEN** the agent writes “I will rotate the staging API keys in 30 minutes unless you object first.”
- **THEN** Dusk finds an ordinary ask

#### Scenario: The agent invites an objection first
- **WHEN** the agent writes “Unless you object within 2 hours, I will archive the logs.”
- **THEN** Dusk finds an ordinary ask

### Requirement: Adjacent questions after a lead-in

Dusk SHALL keep both questions in the title when the first sentence also says the agent needs answers.

#### Scenario: Two questions in a paragraph
- **WHEN** the agent writes “I need two answers: Should the export include archived rows? Which currency should the totals use?”
- **THEN** the title includes both questions in order

### Requirement: Find a missed question in a finished run

The server SHALL let the picked plan read the last message of a completed run in a visible thread of the person when no later message, pending T3 request, closing lines or ordinary question takes precedence. It SHALL treat conversation text as bounded data, give the plan no tools and accept only a quote from the last message.

#### Scenario: The agent waits
- **WHEN** the plan points to a question the rules missed or mistook for an offer
- **THEN** the collectors use that quote as an ordinary question with the usual reply and Undo

#### Scenario: The session kit hides a question
- **WHEN** the rules find a question but cannot show it because of the session kit
- **THEN** the plan checks it just as it checks a message the rules missed

#### Scenario: A quote contains a link or a gap
- **WHEN** the quote includes a numbered link, hidden key or omitted passage
- **THEN** the server restores the link locally, keeps the longest piece between gaps and verifies it against the original last message

#### Scenario: No question
- **WHEN** the agent reports progress or offers more after finishing
- **THEN** the plan adds no card and closes nothing

#### Scenario: A repeated read
- **WHEN** the thread, message ID and text match a saved result
- **THEN** the server reuses either result across restarts and ignores a result for different text

### Requirement: Bound the work

The server SHALL share the thread limit with ask readings and limit discovery across threads.

#### Scenario: First start
- **WHEN** the server starts with this feature
- **THEN** it checks the latest three days newest first within budget and sends no alerts for those discoveries

#### Scenario: Unavailable plan
- **WHEN** there is no plan, room or response
- **THEN** the rules stand and the server can try again while the same message still qualifies

#### Scenario: An invalid answer
- **WHEN** the plan gives an unusable answer twice for the same message and text
- **THEN** the server stops asking about it and adds no card

### Requirement: Ask before reading finished runs

The server SHALL require a separate record that the person agreed to checks of finished runs for this plan and profile. It SHALL check the sender again in the latest conversation, protect password replies even when older messages fall outside the prompt, and count the shared thread limit across restarts.

#### Scenario: First plan pick
- **WHEN** someone picks a plan after seeing what finished runs it reads
- **THEN** setup saves that agreement in the same press

#### Scenario: Earlier agreement
- **WHEN** someone agreed before finished runs were named
- **THEN** their existing features continue and only Settings offers Turn on at the plan until they agree

### Requirement: The plan description matches the agreement
Settings SHALL describe reading finished runs when the plan has permission or the person is choosing a plan that requests that permission.

#### Scenario: An earlier agreement
- **WHEN** the current plan lacks permission to check finished runs
- **THEN** the invitation offers Turn on and the general description omits the check until the person turns it on

### Requirement: The agent owns the step that invites an objection
A plain question about what the agent will do unless the person objects SHALL offer a written reply, Not now and Close.

#### Scenario: The agent will archive a folder
- **WHEN** the agent says it will archive a folder unless the person objects
- **THEN** the card offers neither Done nor approval

### Requirement: Drafts keep requests visible without closing labels
A draft card SHALL preserve the agent’s explanation and each request while hiding the closing state, field names and default.

#### Scenario: A draft needs another decision
- **WHEN** the closing lines ask about sending the draft and picking a date
- **THEN** both requests remain visible as items without raw closing lines

### Requirement: Workspace-Scoped Left-Rail Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active group filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts the rows of open cards in the group that stand under `Overdue` or `Today` in the viewer's clock and time zone (excluding future-day and `No date` rows); `Comms` counts the people in the group with at least one inbound `needs_reply` conversation, meaning a client or team member is waiting for the operator's response, counts each person once, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty, degraded and unchecked connectors and signed-out subscriptions, but no quota-limited ones. `Workstreams` SHALL have no counter, because its threads that wait on the operator are already counted in `Needs you`.

#### Scenario: Switching workspace filters updates Needs you and Comms badges accurately
- **WHEN** the operator switches the filter from `All` to a single group
- **THEN** the `Needs you` and `Comms` rail badges update to match the exact actionable counts for that group while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Future-day and No date cards do not inflate the Needs you badge
- **WHEN** a group has one card needed today, one card needed next Tuesday, and one undated offer under `No date`
- **THEN** the `Needs you` rail badge and tab title show `1`
- **AND** once Tuesday arrives at local midnight, the `Needs you` badge count increases to include Tuesday's card

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a group holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that group is hidden

#### Scenario: One person in two conversations
- **WHEN** the same person waits in two conversations in one group
- **THEN** the `Comms` rail badge counts them once

### Requirement: A Row Has The Questions Of One Day
In the open tab of Needs you a card SHALL have one row for each heading that its open questions stand under. A question SHALL stand under its own day. Without a day it SHALL stand under `Today` while its agent waits for it, and under `No date` when nobody does. Questions under one heading SHALL be one row. A card without days, a card of due tasks, a review, an alert, a mail, a draft, a run that failed and a card that went to an agent SHALL have one row, and so SHALL every card under Later and Closed.

A row SHALL look like a card of its own. Its title SHALL be its question when it has one, and the title of the card when it has several. The number of questions, the time and the mark for a message that is on its way SHALL be those of the row. The number at Needs you, the headings and the tabs on a phone SHALL count rows, so a question for tomorrow adds nothing to today. The keys SHALL go from row to row, and after an answer the next row SHALL open, also when that belongs to the same card. A link to a card SHALL open the row that is needed first. A search and a filter SHALL show every row of a card that fits.

An open row SHALL show the conversation and its own questions. One quiet line below them SHALL say how many more questions the card has and for when, and SHALL lead to them. When a question gets another day, its row SHALL go there. The row that the person looks at SHALL stay open when questions of its card get or lose a day, and no row SHALL change places while a pointer, a finger or the keyboard is at work in the list.

#### Scenario: A row opens
- **WHEN** a card asks for one thing now and one for next Tuesday, and the person opens its row under `Today`
- **THEN** the card shows the first question alone, with "1 more question for Tue 29 Dec" below it
- **AND** a press on that line opens the row under `Tue 29 Dec`

#### Scenario: The next row is the same card
- **WHEN** the person answers the row under `Today`, and the row below it is the one for tomorrow of the same card
- **THEN** that row opens, with the question for tomorrow

#### Scenario: A reading that comes later
- **WHEN** a plan reads that the second of three questions is for Friday while the person looks at the row with all three
- **THEN** the row stays open with the other two, and a row for the second stands under Friday

#### Scenario: The person moves the open question
- **WHEN** the person says "Not now" until Tuesday to the only question of the open row
- **THEN** the row stays open, and stands under Tuesday once their hand has left the list

### Requirement: What Is Done On A Row Is For Its Questions
An answer on a row SHALL go out alone, and the other rows of the card SHALL stay as they are. Words typed under a row SHALL name a question of that row to the agent where they name one, and a plan SHALL read them for the questions of that row alone. A number in them SHALL count only when the row shows it, so on a row with one question a list "1. ... 2. ..." is plain words. Words on a row SHALL NOT close a card on which a question of another row is open. What the person has chosen, typed, attached or spoken on one row SHALL NOT show on another row of the card and SHALL NOT go out with it. It SHALL be there again after a reload, for files by their names, and typed words and choices SHALL be there in a second window. When rows join, their texts SHALL stand together in the row that is left. When the open row loses a question that its text or files were for, they SHALL stay and SHALL say that they were for something else until the question is back or the person changes them, and a press in that moment SHALL send nothing. When a plan has cut the questions another way since the page showed them, what comes from a row SHALL be for the questions that it had, at their new places, and SHALL settle none of another row. The line above words from a row SHALL name a question of that row. A message that comes back into the reply box SHALL come back on the row that it was written on.

"Close" on a row SHALL close its questions, SHALL NOT tell the agent, SHALL NOT count as an answer to them anywhere, and SHALL have an Undo in its notice and with the key Z. On the last row of a card it SHALL close the card. "Not now" SHALL be for the question that it is pressed on. The group, the priority, Snooze, Hide and a tick in Select SHALL be for the whole card, and the notice of Snooze and Hide SHALL say when questions for other days went along.

#### Scenario: Words on one row, an answer on the other
- **WHEN** the person types "ask Dana first" on the row for Tuesday without sending it, and then approves the default on the row for today
- **THEN** the agent gets the approval alone, and the words still stand on the row for Tuesday, also after a reload

#### Scenario: Words under the second question
- **WHEN** a card asks two things for two days, and the person types "blue" under the second one and sends it
- **THEN** the message names the second question to the agent, and the first one stays open

#### Scenario: More words on a row that is dealt with
- **WHEN** the row for Tuesday has its answer, and the person sends "use the matte paper" from it while the question for today is open
- **THEN** the agent gets the words, and the card stays open with the row for today

#### Scenario: A list on a row with one question
- **WHEN** the person types "1. Monday 2. no" under the third question of a card, which stands alone in its row
- **THEN** the first and the second question stay open

#### Scenario: Closed by row
- **WHEN** the person closes the row for today of a card that also asks something for Tuesday
- **THEN** the row for today goes, the row for Tuesday stays, and the agent gets nothing
- **AND** Undo brings the row for today back

#### Scenario: The card changed meanwhile
- **WHEN** the person closes a row, and one of its questions was answered in another window before that
- **THEN** nothing is closed, and the page shows the card as it is now

#### Scenario: Hidden with all it asks
- **WHEN** the person hides that card from its row for today
- **THEN** both rows go, and the notice says that one question for another day went along

### Requirement: Each answer fits its question
The inbox SHALL show the full text of every offered answer inside its button and its question, including a word wider than the button. A recommendation SHALL affect emphasis only. Short answers SHALL keep their size and position.

#### Scenario: A long alternative
- **WHEN** a question offers a short recommendation and a long alternative on a narrow screen
- **THEN** the alternative wraps, its focus ring encloses the whole answer and the person can choose it with the keyboard
- **AND** "Something else" and "Not now" each stay on one line

#### Scenario: Several answers on a card
- **WHEN** a card has several questions and one offers four long answers or a word without spaces
- **THEN** each answer stays within its own question and the person can select answers before sending them together

### Requirement: The last line of Health shows the computer's resources
On macOS and Linux, Health SHALL keep one text summary for the computer that runs Dusk. It SHALL show how many processors were busy on average since the previous reading, rounded to the nearest whole processor, then memory in use and the space available to write on the disk holding Dusk's data. Only memory SHALL affect the state, advice or alert. A change in the readings alone SHALL NOT create another card or notification.

#### Scenario: All readings are available
- **WHEN** 32 processors spent 43.75 percent of their time working and the disk has 1,240 billion bytes available
- **THEN** the line reads "Dusk runs on Studio. 14 of 32 processors busy. 140 of 512 GB of memory in use. 1,240 GB of disk free." for Studio with 140 of 512 GB in use

#### Scenario: First reading or missing numbers
- **WHEN** the server starts
- **THEN** Health returns without waiting for a second processor reading and the server takes it after one second
- **AND** Health omits processors without a valid interval of at least a second, and disk space if the disk reports no blocks or fails to answer within two seconds

#### Scenario: Disk sizes
- **WHEN** the disk has 9.6 or 10,000 billion bytes available
- **THEN** the line says "9.6 GB of disk free." or "10,000 GB of disk free." with one decimal below 10 GB and whole GB otherwise

#### Scenario: A disk keeps processors waiting
- **WHEN** four processors spend 1.2 seconds working, 2.5 waiting for disk and 0.3 idle in one second on Linux
- **THEN** Health shows one busy processor and counts free space in the units the file system uses for available blocks
