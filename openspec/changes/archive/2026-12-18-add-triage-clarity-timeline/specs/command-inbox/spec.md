## ADDED Requirements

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
