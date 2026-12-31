## Why

Someone who knows a point's number or a few words of its title has to find it by hand in a list that can hold thousands of points.

## What Changes

Find points in the command palette. Open the chosen point in Flow and keep its ID in the address so that someone can return to it.

## Capabilities

### Modified Capabilities

- `flow` supports finding and opening a point by its title, number or ID.

## Impact

- Match points in `packages/shared/src/flow.ts` and test the rules in `packages/shared/src/__tests__/flow.test.ts`.
- Share a read in `web/src/components/flow/useFlowList.ts` and prepare results in `web/src/components/flow/point-results.ts`.
- Show results in `web/src/components/CommandPalette.tsx` and test them in `web/src/components/__tests__/CommandPalette.test.tsx`.
- Open the card through `web/src/App.tsx`, `web/src/components/flow/FlowPage.tsx` and `web/src/lib/location-links.ts`. Exercise the links and the case without a list in `scripts/e2e-smoke.mjs`.

No server change or new dependency.
