## Why

When a browser check fails and its second try runs out of time, the answer loses the name of the failed step. Finding the cause then takes a separate search.

## What Changes

Log the first failed step and its short message and save them before retrying. A completed second try replaces that result. Allow 13 minutes for the group that runs the browser and 16 for its job.

## Capabilities

### Modified Capabilities
- `tests-on-github` reports an interrupted browser retry.

## Impact

Only the browser group gets more time. The same four machines run the same checks.
