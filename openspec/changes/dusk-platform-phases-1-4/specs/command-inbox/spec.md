## REMOVED Requirements

### Requirement: Holistic Workstreams Board
**Reason**: The Workstreams tab now shows tracker issues and their reviews. The thread board and its three counts are gone.
**Migration**: The `tracker-workstreams` capability describes the tab. Threads that wait on the operator are in Needs you, and the command palette finds every thread and opens its card, or the thread in T3 when it has no open card. Filtering by workspace moves to "Simplified Queue, Workstreams, and Health Surfaces".

### Requirement: Rich PR Diagnostics, Workstream Filtering, and Inline Peek
**Reason**: These controls sat on the thread rows, which are gone.
**Migration**: The `tracker-workstreams` capability shows where each pull request stands and has its own filters. A thread's messages are on its card. To move a thread to another account, change its model from the card's reply box.

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
**Reason**: Workstreams has no counter any more, because its tab lists no threads.
**Migration**: Replaced by "Workspace-Scoped Left-Rail Counters". The other counters do not change.

### Requirement: Native T3 Runtime Request Collection and Distinct Presentation
**Reason**: A pending request no longer marks a row in Workstreams, because its tab lists no threads.
**Migration**: Replaced by "Native T3 Runtime Requests in Needs You". Collection, cards and clearing do not change.

## ADDED Requirements

### Requirement: Workspace-Scoped Left-Rail Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in workspace; `Comms` counts strictly inbound `needs_reply` items in workspace, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty connectors and signed-out subscriptions only. `Workstreams` SHALL have no counter, because its threads that wait on the operator are already counted in `Needs you`.

#### Scenario: Switching workspace filters updates Needs you and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you` and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden

### Requirement: Native T3 Runtime Requests in Needs You
The system SHALL collect pending T3 `secret_request`, `user_input_request`, and `approval_request` turn items from user-opened non-excluded threads, SHALL recover uniquely matching public authorization URLs via sanctioned T3 inspection when masked in history, SHALL auto-resolve cards once their T3 turn item completes or cancels, and SHALL keep native T3 approvals visually and behaviorally distinct from plain chat replies when T3 requires responding inside T3 directly.

#### Scenario: Pending T3 sign-in secret request surfaces in Needs You
- **WHEN** an active T3 thread pauses on a pending `secret_request` with a device code and sign-in URL
- **THEN** an open Urgent card appears with the device code copy control, sign-in link, and T3 deep-link, and it closes once the turn item completes in T3

## MODIFIED Requirements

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

### Requirement: Local Hold-to-Talk Voice Transcription
The system SHALL transcribe browser-recorded audio locally on the host using `faster-whisper` and populate the active card's reply composer without sending audio to external cloud APIs. On a host where local transcription is not installed, the system SHALL turn dictation off, say so, and keep typed replies working.

#### Scenario: Voice reply populates composer for review
- **WHEN** the operator holds Space or the microphone button, speaks a reply, and releases
- **THEN** the audio is transcribed locally by `faster-whisper` and inserted into the card's reply input for review or immediate dispatch

#### Scenario: Dictation is not installed
- **WHEN** local transcription is not installed on the host
- **THEN** the microphone button is disabled and says that voice is not set up on this host, holding Space does nothing, and an audio upload is answered with 503 and the same explanation

### Requirement: Direct T3 Thread Dispatch and Account Switching
The system SHALL dispatch text replies, voice-transcribed replies, default approvals, lane switches, and provider/model changes to T3 threads using the official local `t3 thread` CLI without directly writing to T3's SQLite database.

#### Scenario: Taking a card default dispatches to the owning thread
- **WHEN** the operator activates `Approve default` on an open decision card bound to a T3 thread
- **THEN** the server invokes `t3 thread send <threadId> -` with the operator's approval message piped over stdin and records an audit entry

#### Scenario: Switching a thread subscription/model
- **WHEN** the operator selects a different subscription account and model in the reply box of a thread's card
- **THEN** the server invokes `t3 thread configure <threadId> --provider <providerId> --model <model>` and reflects the updated assignment

### Requirement: Direct New Workstream Launcher
The system SHALL expose active non-excluded T3 projects in the live snapshot and SHALL provide an authenticated, policy-enforced `POST /api/threads/start` endpoint. `Start a new thread` in the command palette SHALL open a dialog (`NewWorkstreamModal`) that starts a T3 thread with project selection, optional provider/model override, optional git worktree/branch, and local voice dictation. When a launch may already have started a thread, the dialog SHALL tell the operator to check T3 before trying again.

#### Scenario: Excluded project or invalid git ref is rejected
- **WHEN** a request attempts to launch a thread against an excluded project or passes a flag-like git ref or mismatched provider/model pair
- **THEN** `POST /api/threads/start` rejects the request with HTTP `403` or `400` without spawning `t3`

### Requirement: Operator-Opened T3 Thread Scope
The system SHALL include every unsettled thread that is the person's, subject to archive, deletion and title exclusions. A thread SHALL be the person's when they opened it in T3, when T3's own command opened it, and from their first own message in it on when another agent or a scheduled task opened it. Until then such a thread SHALL be included only while T3 itself waits in it for an approval or an answer. A part of another thread's work, such as a subagent, a delegated task or a fork, and the old copy of a thread that moved to another machine SHALL stay out. The system SHALL close cached asks of threads it leaves out when T3 confirms whose they are. A settled override or settlement newer than any reopening SHALL hide the thread, its asks and native requests.

#### Scenario: Agent-opened root thread is excluded from Inbox and Workstreams
- **WHEN** an agent or a scheduled task opens a thread, and a run in it fails or ends with `NEEDS YOU`
- **THEN** neither Needs you nor the command palette includes it, nothing alerts, and a successful lookup closes its legacy asks

#### Scenario: T3 waits in a thread that an agent opened
- **WHEN** T3 waits for an approval or an answer in a thread without a parent, whoever opened it
- **THEN** until T3 has the answer, Needs you has a card for it and the command palette lists the thread

#### Scenario: The person writes in a thread that an agent opened
- **WHEN** a person writes there, or answers a question of T3 there with words, in T3 or in Dusk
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

### Requirement: Simplified Queue, Workstreams, and Health Surfaces
The system SHALL group open cards under Due, Urgent and Waiting, without buried-turn counters, filters or dividers. Workstreams SHALL show tracker work only, as the `tracker-workstreams` capability describes, without thread groups, thread actions, compaction chips or quota bars. Health SHALL focus on connector faults and authentication issues, keeping Push, Voice and Rules settings available without quota bars or tracker tables.

#### Scenario: Healthy host with quota-limited subscriptions shows a calm Health view
- **WHEN** no connector is broken and no subscription is signed out
- **THEN** Health shows the authenticated accounts summary without an alert banner, rail badge or quota bars

#### Scenario: Quiet workstreams
- **WHEN** a tracker project has no unfinished issue and no open pull request
- **THEN** Workstreams leaves it out until the operator chooses `Include completed`

#### Scenario: Workspace filtering isolates domains
- **WHEN** the operator switches the workspace tab to a single workspace
- **THEN** only the cards and conversations of that workspace, and the workstreams of its context, are shown

### Requirement: Dynamic Provider Catalog and Per-Model Effort Picker
The system SHALL expose `GET /api/providers/catalog` describing enabled T3 provider instances, short badges, accent colors, status, available models, and per-model effort options (`effort`, `reasoningEffort`, `thought_level`), SHALL provide a 3-column provider, model, and effort picker across the reply composer, the new thread dialog, and automation settings, and SHALL forward validated effort options through `t3 thread configure --option` and `t3 thread start --option`.

#### Scenario: Operator changes model and thinking effort on a thread
- **WHEN** the operator picks a provider slot, model, and effort level in the 3-column picker
- **THEN** the server validates the option against the provider catalog, runs `t3 thread configure` with `--option <id>=<value>`, updates the live snapshot, and offers an Undo toast

### Requirement: Settle a workstream
The server SHALL have an endpoint that settles a T3 thread through local T3 MCP, after it checks the thread ID, the exclusion policy and write access. The Workstreams tab lists no threads, so the operator settles a thread in T3 itself.

#### Scenario: Settlement result
- **WHEN** a client asks the server to settle a thread
- **THEN** a second request for the same thread is refused while the first one runs, and success confirms settlement with a refreshed snapshot
- **AND** failure leaves local work intact and reports the error
