## Why

An open conversation makes T3 build the same window every few seconds. After a long stretch of tool calls, the server also walks back through earlier parts every 30 seconds.

## What Changes

Share reads between pages, check the thread's news before reading and space reads by how long T3 took.

## Capabilities

### Modified Capabilities
- `t3-environments` keeps the newest page over a paired link.

## Impact

The server changes how often it reads a conversation for a page on either end of a link. The page marks an explicit Retry on the existing request.

With a history reader, a missing link can also trigger a search through the same parts at each poll. Keep finished link text and space retries for missing text.
