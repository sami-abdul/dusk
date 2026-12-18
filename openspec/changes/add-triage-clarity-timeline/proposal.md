# Proposal: Triage Clarity, Signal Quality, and Inline Thread Timeline

## Why

Live operation on the primary host exposed three high-impact friction points in the Needs You queue:
1. Long-running HQ threads accumulated dozens of stale open cards because multi-card sibling protection waited indefinitely for a `DONE` block that continuous HQ threads rarely emit.
2. Status updates whose `Needs operator:` line explicitly stated `None` or `None right now` still opened fake `NEEDS YOU` cards.
3. Passing mentions of messaging channels like WhatsApp inside research asks triggered `outbound_draft` classification, showing a send-confirmation slider with no actual draft.

On the decision UI side, raw markdown syntax appeared in card bodies and comms messages, inspecting surrounding conversation turns required leaving Command Inbox for T3, outbound drafts could not be edited inline before copying, and recent audit history was hidden until the queue hit zero.

## What Changes

- Filter no-op `Needs operator` lines (`None`, `None right now`, `No action needed`) while preserving explicit conditional asks.
- Track single-card Command Inbox replies in `dispatched_replies` so sibling asks remain protected while direct human turns followed by completed agent turns cleanly supersede earlier HQ thread cycles.
- Tighten `outbound_draft` classification to actual `**Draft for ...**` blocks or explicit send/approve draft asks, and seamlessly migrate existing card fingerprints on classifier updates without duplicates.
- Enrich `GET /api/threads/:threadId/messages` with timestamped message history from `t3-history` (with CLI fallback) so the UI can pinpoint buried turns.
- Add safe React Markdown rendering, an inline `Ask message` / `Thread timeline` toggle with a buried-turn divider, an editable draft preview box on outbound draft cards, queue search and quick-filter pills, quick-reply chips, and a slide-over Activity drawer.
