## ADDED Requirements

### Requirement: Signal-Filtered Triage Queue
The collector SHALL suppress no-op closing lines (`None`, `None right now`, `No action needed`) while retaining explicit conditional operator asks, SHALL resolve asks from prior completed human-agent cycles on long-running threads without wiping sibling asks during single-card Command Inbox replies, and SHALL classify cards as `outbound_draft` only when an extracted draft block or explicit outbound send/approval ask is present.

#### Scenario: Long-running HQ thread completes a human-agent turn cycle
- **WHEN** an operator replies directly in T3 to an earlier ask and the agent completes a subsequent closing block
- **THEN** open cards from before that direct human reply auto-resolve as `answered_in_t3`
- **AND** open asks emitted in the current cycle remain visible until resolved

#### Scenario: Single-card reply dispatched from Command Inbox preserves sibling asks
- **WHEN** a thread has two open asks in the current cycle and the operator replies to one ask from Command Inbox
- **THEN** only the replied card marks done and the sibling ask remains open across subsequent syncs

### Requirement: Inline Thread Timeline, Safe Markdown, and Editable Drafts
The decision workspace SHALL render card bodies and comms content as safe formatted Markdown without raw HTML injection, SHALL allow operators to inspect the recent timestamped T3 thread timeline inline with a visual buried-turn divider, SHALL allow local editing of extracted outbound drafts before copying, and SHALL expose recent audit entries in an on-demand Activity drawer.

#### Scenario: Operator inspects buried ask context inline
- **WHEN** an operator opens the `Thread timeline` tab on a buried T3 card
- **THEN** Command Inbox displays recent timestamped operator and agent turns and marks where later turns landed after the ask
