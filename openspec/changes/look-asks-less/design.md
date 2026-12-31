## Context

T3 used to search once per word and again for the messages around each reply. An incomplete search or a missing message could fail the first step before the plan saw anything. The retry schedule repeated its last delay indefinitely.

## Goals / Non-Goals

Read each part once per look. Leave searches through the history reader and the plan's access rules alone.

## Decisions

- Keep recent conversations in this Dusk process for an hour after the last use. Limit each to 32,000 messages and 32 million characters of JSON. Across all links keep up to 64 conversations with at most 64,000 messages and 64 million characters in total. That bounds the retained text at 128 MB at two bytes per character. Objects and indexes need extra memory. Reserve room for two growing reads so ten large conversations cannot keep evicting one another. Keep the newest messages when a conversation is too large. Treat missing context as unknown.
- Each new look starts at the newest part and stops when it reaches a known message. Replace overlapping messages and discard anything taken back. Check the thread list on every read and mark messages with the current receipts. A missing row needs a separate check on the same paced link, good for 65 seconds. An excluded row takes effect at once. If the thread changes during the first read, refresh from the newest part once.
- One part at a time per link. Count the round trip, wait nine times as long up to five seconds and also allow at most six seconds in a rolling minute. Yield to other looks during a long read. Keep the cursor across waits and failures. Search in batches of about five milliseconds so Dusk can answer other requests.
- Retry after two, ten and thirty minutes. A page or a plan step breaks the run of failures. After four consecutive failures, show what could not be read until a relevant message arrives, a new place becomes available or Dusk restarts. Neither a paced pause nor an offline computer counts as a failure. Check the connection again after thirty seconds without asking T3. A new look still counts toward the shared limit of 60 starts per clock hour and 400 across 24 hourly buckets.

## Risks / Trade-offs

Long conversations take longer to read. The card stays visible and the plan waits for the conversation. A later look may have to read again after eviction.
