## Context

The existing check has two machines, a browser and one result per point.

## Goals / Non-Goals

Try the whole path from the shop file to T3. Leave application code alone.

## Decisions

Give Flow its own job in each setup. Use the existing rig, page and report. Check actual thread messages, card identity and alerts after each change.

## Risks / Trade-offs

File changes take a whole reading interval. Keep a separate time limit on each wait and name the operation that ran out of time.
