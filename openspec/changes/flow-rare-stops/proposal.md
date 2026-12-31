## Why

A busy database can stop Dusk after it reads a new list. A second server can take an answer too soon, and a failed try can leave a mark that prevents the next delivery.

## What Changes

Retry the work after a reading, leave fresh presses with the server that took them and clear the transport mark once a try definitely failed before sending.

## Capabilities

### Modified Capabilities

- `flow` recovers after a busy database or an interrupted retry.

## Impact

Only the file reader and answer queue on a server with a Flow file change.
