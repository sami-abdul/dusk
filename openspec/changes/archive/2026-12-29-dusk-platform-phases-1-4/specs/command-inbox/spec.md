## REMOVED Requirements

### Requirement: Holistic Workstreams Board
**Reason**: The Workstreams tab lists the work that Dusk found. The thread board and its three counts are gone.
**Migration**: The `workstreams-page` capability describes the tab. Threads that wait on the operator are in Needs you, and the command palette finds every thread and opens its card, or the thread in T3 when it has no open card. Filtering by workspace moves to "Simplified Queue, Workstreams, and Health Surfaces".

### Requirement: Rich PR Diagnostics, Workstream Filtering, and Inline Peek
**Reason**: These controls sat on the thread rows, which are gone.
**Migration**: The `workstreams-page` capability shows where each pull request stands and has tabs and a search. A thread's messages are on its card. To move a thread to another account, change its model from the card's reply box.

### Requirement: Trustworthy Workspace-Scoped Left-Rail Notification Counters
**Reason**: Workstreams has no counter any more, because its tab lists no threads.
**Migration**: Replaced by "Workspace-Scoped Left-Rail Counters". The other counters do not change, nor does the rule that only what is overdue or for today counts in `Needs you`.

## ADDED Requirements

### Requirement: Workspace-Scoped Left-Rail Counters
Left-rail navigation counters SHALL be computed by a pure function (`computeRailBadges`) scoped to the active workspace filter, rendered with animated `GlassCounter` badges that hide at zero and dim to 50% when disconnected or stale (>5 minutes): `Needs you` counts open cards in the workspace that fall under `Overdue` or `Today` in the viewer's clock and time zone (excluding future-day and `No date` cards); `Comms` counts strictly inbound `needs_reply` items in workspace, meaning a client or team member is waiting for the operator's response, and never counts pending drafts, calls, operator-last conversations, automated senders, closing acknowledgments, or archived items; `Health` counts global faulty, degraded and unchecked connectors and signed-out subscriptions, but no quota-limited ones. `Workstreams` SHALL have no counter, because its threads that wait on the operator are already counted in `Needs you`.

#### Scenario: Switching workspace filters updates Needs you and Comms badges accurately
- **WHEN** the operator switches the workspace filter from `All` to a single workspace
- **THEN** the `Needs you` and `Comms` rail badges update to match the exact actionable counts for that workspace while `Health` remains global and stays hidden (`0`) when only quota-limited subscriptions exist

#### Scenario: Future-day and No date cards do not inflate the Needs you badge
- **WHEN** a workspace has one card needed today, one card needed next Tuesday, and one undated offer under `No date`
- **THEN** the `Needs you` rail badge and tab title show `1`
- **AND** once Tuesday arrives at local midnight, the `Needs you` badge count increases to include Tuesday's card

#### Scenario: Pending draft alone raises no Comms badge
- **WHEN** a workspace holds one `pending_review` outbound draft and no inbound `needs_reply` item
- **THEN** the `Comms` rail badge for that workspace is hidden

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
