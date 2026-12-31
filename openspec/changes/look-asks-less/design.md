## Context

T3 used to search once per word and again for the messages around each reply. An incomplete search or a missing message could fail the first step before the plan saw anything. Each later attempt could repeat the same searches.

## Goals / Non-Goals

Read each part once per look. Leave searches through the history reader and the plan's access rules alone.

## Decisions

- Keep recent conversations in this Dusk process for an hour after the last use, or 75 minutes while a look is waiting for the next attempt. Limit each to 32,000 messages and 32 million characters of JSON. Across all links keep up to 64 conversations with at most 64,000 messages and 64 million characters in total. That bounds the retained text at 128 MB at two bytes per character. Objects and indexes need extra memory. Let two reads grow per link so a slow computer leaves the others free. Keep the newest messages when a conversation is too large. Treat missing context as unknown.
- Each new look starts at the newest part and stops when it reaches a known message. Replace overlapping messages and discard anything taken back. Check the thread list on every read and mark messages with the current receipts. A missing row needs a separate check on the same paced link. An exclusion drops the copy. Each run uses one copy, so an overlapping look cannot change the messages beneath a step. After a wait for a plan, refresh the newest messages to pick up edits and rewinds. If the thread changes during the first read, refresh from the newest part once.
- One part at a time per link. Give each request twenty seconds, then leave the link alone for nine times the round trip. A slow part can take more than six seconds in one minute. The following pause pays for that time. Search in batches of about five milliseconds so Dusk can answer other requests.
- Keep the existing retry schedule of two, ten, thirty and then sixty minutes. Each retry resumes at the failed part. A successful part resets the next retry to two minutes. An offline computer and a pause between parts use no retry. The previous result stays on the card until another look ends. A new look still counts toward the shared limit of 60 starts per clock hour and 400 across 24 hourly buckets.

## Risks / Trade-offs

Long conversations take longer to read. The card stays visible and the plan waits for the conversation. A later look may have to read again after eviction.
