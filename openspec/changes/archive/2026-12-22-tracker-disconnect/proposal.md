## Why

Pressing Disconnect on Linear or Plane showed the tracker as disconnected in Settings while every sync, Workstreams read and tracker change from a card kept using the key in `linear.env` or `plane.env`. After a pasted key was disconnected, its tracker rows were kept and its triage cards were rebuilt from them for good.

## What Changes

- Disconnect on any connector records that the person disconnected it, in the connector store, so it survives a restart. Connecting again with the settings file clears it; a key or sign-in connected instead is used while the file key stays ignored.
- While that holds for Linear or Plane, no reader or writer uses its settings-file key: Needs You sync, Workstreams, tracker changes from a card, and the linked-key check. The settings file is never edited or deleted.
- A tracker read with no key on a disconnected tracker removes that tracker's stored items, so its triage cards close. A failed or timed-out read still keeps them.
- Disconnect on Linear or Plane starts a sync and a Workstreams read at once, and a Workstreams read that started before the Disconnect keeps nothing.
- An install that reads a settings file and never pressed Disconnect works as before.

## Impact

- `server/src/connectors/store.ts`, `oauth-pkce.ts`, `index.ts`; `server/src/collectors/tracker-credentials.ts`, `trackers.ts`; `server/src/sync.ts`; `server/src/workstreams/service.ts`, `routes.ts`, `sources.ts`; `server/src/index.ts`; `server/src/types.ts`.
