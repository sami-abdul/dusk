## 1. Disconnect holds

- [x] 1.1 Failing tests for the settings-file key after Disconnect and for kept rows after a pasted key is disconnected
- [x] 1.2 Store the person's Disconnect in the connector store; clear it on any connect
- [x] 1.3 Route every settings-file key read through one gate: sync, Workstreams, card changes, linked-key check
- [x] 1.4 Remove a disconnected tracker's items so its cards close; keep them on a failed read
- [x] 1.5 Refresh Needs You and Workstreams when Linear or Plane is disconnected

## 2. Gaps from the re-check

- [x] 2.1 Failing tests: an upgrade forgets an old Disconnect; a close sends its write after a Disconnect; a paged read asks for more pages
- [x] 2.2 Fill the Disconnect table once on upgrade from the old status and its token_revoked event
- [x] 2.3 One guard, trackerAccessGuard, checks the connector generation and file key before every Linear and Plane request
- [x] 2.4 Workstreams readers send every request, retries included, through trackerAccessGuard; open windows read again after a Disconnect
- [x] 2.5 Pin settings-file tasks to a count of Disconnects; a hidden window keeps a Disconnect for when it shows and drops the earlier answer
- [x] 2.6 Store the account each tracker item was read with and refuse a card change for another; a Disconnect takes that tracker's Workstreams rows off at once
