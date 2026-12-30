## Why

A card for a T3 form can have a 430-character ID. When a page asks how that card ended, the server refuses the whole group. Old drafts then stay under "Not sent".

## What Changes

Accept the same ID length for a closed card as for a card link. Keep each lookup small enough to reach the server even when a page needs a hundred long IDs.

## Capabilities

### Modified Capabilities

- `inbox-replies` checks how each card ended even when the ID of a T3 form is long.

## Impact

The shared card limit in `packages/shared/src/schemas.ts`, the lookup in `server/src/index.ts` and its tests in `server/src/__tests__/contexts.test.ts`, and the page in `web/src/lib/closed-cards.ts` and `web/src/components/inbox/__tests__/unsent.test.tsx`. No change to what the browser saves.
