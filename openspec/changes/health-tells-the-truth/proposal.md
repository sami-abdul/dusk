## Why

Health is green when things are broken. With no T3 connected, with a machine offline or with another T3 profile it says "No connector checks yet", and no machine is named anywhere. When Dusk itself is stopped the page keeps saying "All connectors healthy". A plan that ran out and a plan nobody checked both show a green tick and "Authenticated". A tool that fails says "Linear HTTP 401", with no button to the fix, and the strip above it repeats the same fault and has a button that does nothing on this page.

## What Changes

- The page starts with one list: what needs a look, each with what it means and one button to the fix. The number is the same as on the sidebar's badge. "Everything works" shows only when T3 is connected on every machine, nothing is on that list, and the page is still in touch with Dusk. A machine that is away is named there instead.
- Health names every machine with its state: connected and through what, connecting, offline since when, to be paired again, or turned off. T3 missing, stopped on this computer or on another profile, and a machine to be paired again, count as things that need a look. Another machine that is only offline does not.
- The plan picked for tidying is on that list while T3 says that it is signed out, turned off, out of room or gone, with a button to pick another one. Dusk knows it from the list T3 sends by itself, so nothing more is asked of T3.
- Every connected tool shows what came in from it, or that it could not be read.
- Each plan that T3 has shows its real state in the words of the tidying cards: how much is left, out of room and until when, signed out, or not known.
- The computer Dusk runs on gets one line in plain words at the end. What its agents check on their own is in a closed part above it.
- The strip at the top of the other pages names the fault in the same words and opens Health. It is not shown on Health.
- The copy of the activity list goes. The sidebar opens the full one.
- "Pair it again" leads to a button that says so. The map of machines showed only a plus and a switch there.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: what the Health page, its badge and the strip say, and when they may say that everything works.

## Impact

- `packages/shared/src/contracts/environments.ts`, `types.ts`, `schemas.ts`, `sorting.ts`: how T3 stands, and what counts
- `server/src/t3-host/machine-health.ts` (new), a few lines in `server/src/t3-host/routes.ts` and `server/src/sync.ts`, the words of the host row in `server/src/collectors/health.ts`, a row for unreadable WhatsApp chats in `server/src/whatsapp/intake.ts`
- `GET /api/plans` (new), from `server/src/services/maintenance-plans.ts`
- `web/src/components/HealthView.tsx`, new `web/src/components/health/` with the page's words, its reads and the strip, a few lines in `web/src/App.tsx`, `web/src/components/T3CoverageBanner.tsx`, the button of a machine in `web/src/components/environments/EnvironmentsListView.tsx`
