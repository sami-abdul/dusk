## Context

Health is drawn from `snapshot.healthChecks`, `snapshot.subscriptions` and the coverage notice. No row says anything about a machine, and the page has no notion of being out of touch with the server. The plan below is written before any code.

## Decisions

### One row for each machine, written by the server

`server/src/t3-host/machine-health.ts` turns the machine list into health rows of category `t3`, with ids `machine:<id>` and `t3:none`. The server writes the final words: `summary` is the title, `repairHint` the second line, `detail` the "This computer" tag.

| Machine | Status | Words |
| --- | --- | --- |
| online | ok | Connected |
| compatibility | ok | Connected through T3's history |
| connecting | unknown | Connecting |
| disabled | unknown | Turned off |
| degraded, another machine | degraded | Offline, with the time it was last reached |
| degraded for over a minute, this computer | broken | T3 is not running on this computer. Start T3. Dusk connects by itself. |
| sign_in | broken | Pair it again. Its access to T3 has ended, so nothing new comes in from it. |
| none at all | broken | T3 is not connected. Dusk reads your agents from T3, so nothing new comes in until then. |

"Offline since" is the newest `lastSuccessAt` of the machine's routes, which are checked every 15 seconds. `lastSyncedAt` is only the time of the last event, so a quiet machine would look offline for hours.

A history reader that stands in for a machine counts as connected, so nobody who reads T3 that way is told that T3 is missing.

The rows are not stored. `sync.environmentHealth` is a hook beside `sync.environmentPushCards`, merged where the snapshot takes the stored rows and counted in `healthIssues`. A change of a machine already sends a snapshot.

### What counts

`isActionableHealthCheck` in `packages/shared/src/sorting.ts`, and its copy on the server, also count a broken `t3:profile`, `t3:none` and `machine:*`. The badge stays the sum of its red and amber entries. Another machine that is only offline is no fault: a laptop that sleeps is normal.

### Words live in one place in the web app

`web/src/lib/health-words.ts` has one pure function from a snapshot to the list of what needs a look: id, tone, logo, title, one line, one button, time. The page, the strip and the badge read the same list, so the three cannot disagree.

The tracker rows keep their stored `summary`. `linked-accounts/intake.ts` and the automation read those texts, so the plain words are made in the web app.

### When the page may say that everything works

Only when T3 is connected, the list is empty and the page is in touch with the server. While T3 connects, the page says so. When the live connection is lost or the state is old, the page says since when, and shows nothing in green.

### Plans

The first version reads `snapshot.subscriptions`. Room left from T3 itself comes from the rules that the tidying step adds in `services/maintenance-plans.ts`, once those are on main. Two sets of rules for the same number would drift.

### The host row

Memory in use, on Linux only, because `os.freemem` leaves out memory that a Mac gives back at once and so reads as almost full. How long the computer has been running. No load numbers.

## Risks

- `sync.ts`, `t3-host/routes.ts` and `App.tsx` are shared with other open work, so each gets a few lines and no more.
- The texts of the old page are pinned in `pr12-r1-web-hardening`, `slice4-frontend`, `pr11-frontend`, `badges-urgency`, the shared `sorting` test, `cross-phase`, `scripts/e2e-smoke.mjs`, `scripts/capture-screens.mjs` and `scripts/lib/synthetic-app.mjs`. Each changes with the page, and none is loosened.
- The page gets a new layout, so a picture goes to the maintainer before the merge.
