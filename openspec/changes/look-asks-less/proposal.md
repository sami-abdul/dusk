## Why

One card can make T3 search the same conversation hundreds of times. An unanswered request can start those searches again every hour.

## What Changes

- Read linked conversations in parts and search them in Dusk. Share the read between looks and limit the work on each link.
- Say when older messages did not fit. Stop after four failed attempts and keep the place reached between attempts.
- Keep the history reader and the rules for what a plan may see.

## Capabilities

### Modified Capabilities

- `plan-looks-itself` limits the work on T3 and ends a look that keeps failing.

## Impact

The server reads linked history for cards and stores the outcome of a failed look. No new service or setting.
