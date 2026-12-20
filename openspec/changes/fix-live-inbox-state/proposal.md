## Why

Settled threads and completed runs still demand attention. Timing hints can bury a deadline, and workspace changes can hide cached work.

## What Changes

- Match open cards and workstreams to live T3 settlement and run state. Let operators settle a row through T3.
- Show and sort by the time each request needs action.
- Move cached work out of retired workspaces and clear obsolete filters without losing drafts.

## Capabilities

### New Capabilities

### Modified Capabilities

- `command-inbox` changes thread visibility, queue ordering and workspace reconciliation.

## Impact

The T3 collectors, SQLite cache, thread actions, Needs You and Workstreams change together. The new settle route uses local MCP and leaves T3 storage read-only.
