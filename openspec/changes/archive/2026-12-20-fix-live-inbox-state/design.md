## Context

The history reader caps rows. A missing row cannot prove that a thread settled. The inbox retains work between syncs and some sources can be offline.

## Goals / Non-Goals

Keep T3 authoritative for settlement and active runs. Preserve cached content, user selections and drafts. Leave host configuration and vendor code alone.

## Decisions

- Filter settlement before paging. Check cached thread IDs for positive evidence so a partial read cannot close an ask.
- Read active runs alongside thread metadata. Keep message history bounded and include quiet threads in All.
- Use the local T3 MCP tool for settlement. Apply the same local cleanup as sync after a successful tool result.
- Select the clock and its own zone once for both display and ordering. Keep immediate requests separate from timestamps so they keep their Now label.
- Reuse workspace rules on retired IDs before reconciliation. Waiting for fresh data would strand offline items.

## Risks / Trade-offs

- A failed MCP call could leave the two views out of step. Keep the row on error and let the next sync verify it.
- Mixed history and deadline text can be ambiguous. Prefer explicit finish cues and test competing clocks.
