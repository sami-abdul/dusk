## Why

An agent can open a thread that asks the person questions. The inbox misses those questions until the person writes there, even when their Flow list names the thread.

## What Changes

Treat each local thread in the list as the person's from its start. Keep that choice when the list changes. Show earlier questions quietly on the first reading.

## Capabilities

### New Capabilities

- `flow-threads` tells both readers which local threads belong to the person.

## Impact

The history reader, the local link and alerts use the same saved IDs. No new setting or dependency.
