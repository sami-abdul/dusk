## Why

Health is green when things are broken. With no T3 connected, with a machine offline or with another T3 profile it says "No connector checks yet", and no machine is named anywhere. When Dusk itself is stopped the page keeps saying "All connectors healthy". A plan that ran out and a plan nobody checked both show a green tick and "Authenticated". A tool that fails says "Linear HTTP 401", with no button to the fix, and the strip above it repeats the same fault and has a button that does nothing on this page.

## What Changes

- The page starts with one list: what needs a look, each with what it means and one button to the fix. The number is the same as on the sidebar's badge. "Everything works" shows only when T3 is connected, nothing is on that list, and the page is still in touch with Dusk.
- Health names every machine with its state: connected, connecting, offline since when, to be paired again, or turned off. T3 missing, stopped on this computer or on another profile, and a machine to be paired again, count as things that need a look. Another machine that is only offline does not.
- Every connected tool shows what came in from it, or that it could not be read.
- Each plan shows its real state: how much is left, used up until when, signed out, or not checked.
- Facts about this computer are in plain words, in a closed part at the end.
- The strip at the top of the other pages names the fault in the same words and opens Health. It is not shown on Health.
- The copy of the activity list goes. The sidebar opens the full one.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what the Health page, its badge and the strip say, and when they may say that everything works.

## Impact

- `server/src/t3-host/machine-health.ts` (new), one line in `server/src/t3-host/routes.ts` and `server/src/sync.ts`, the words of the host row in `server/src/collectors/health.ts`
- `packages/shared/src/sorting.ts`: which rows count
- `web/src/components/HealthView.tsx`, new `web/src/components/health/` and `web/src/lib/health-words.ts`, the strip in `web/src/App.tsx`, `web/src/components/T3CoverageBanner.tsx`
