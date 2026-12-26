## Why

After a tracker Disconnect, a Workstreams request sent before it could still answer between the event that takes the tracker's rows off and the reload event, and put the rows back. Each stored tracker item also kept an unsalted hash prefix of the settings-file key it was read with, so a copy of the database could confirm a guessed key.

## What Changes

- The first Disconnect event a Workstreams window gets cancels the request it has out, so its answer is never shown.
- The account a tracker item was read with is stored as a hash keyed by a secret derived from the install's connector key, which lives outside the database. Without that key, a secret made for the running process is used. Stamps carry a version prefix.
- Stored stamps without the prefix, written by the previous build, are cleared when the database opens. A change to such a row is refused once and the tracker is read again, as for rows from older builds.

## Impact

- `web/src/components/WorkstreamsView.tsx`; `server/src/collectors/trackers.ts`; `server/src/connectors/token-store.ts`; `server/src/db.ts`; `server/src/index.ts`; `server/src/types.ts`.
