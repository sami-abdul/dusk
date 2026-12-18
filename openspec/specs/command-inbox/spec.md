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
