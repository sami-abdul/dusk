## Context

T3 used to search once per word and again for the messages around each reply. An incomplete search or a missing message could fail the first step before the plan saw anything. The retry schedule repeated its last delay indefinitely.

## Goals / Non-Goals

Read each part once per look. Leave searches through the history reader and the plan's access rules alone.

## Decisions

- Keep recent conversations in this Dusk process for ten minutes of disuse. Limit each to 32,000 messages and 32 million characters of JSON. Keep at most four times those totals across all links. Keep the newest messages when a conversation is too large. Treat missing context as unknown.
- Each new look starts at the newest part and stops when it reaches a known message. Replace overlapping messages and discard anything taken back. Check permission on every read and mark messages with the current receipts.
- One part at a time per link. Count the round trip, wait nine times as long up to five seconds and also allow at most six seconds in a rolling minute. Yield to other looks during a long read. Keep the cursor across waits and failures.
- Retry after two, ten and thirty minutes. After failure four, show what could not be read until a relevant message arrives or Dusk restarts. An ordinary pause counts as no failure. A new look still counts toward the shared limit of 60 starts per clock hour and 400 across 24 hourly buckets.

## Risks / Trade-offs

Long conversations take longer to read. The card stays visible and the plan waits for the conversation. A later look may have to read again after eviction.
