## Why

Dusk runs all day on a laptop. With nobody looking at it, it uses about 14% of one core, and its memory has peaked at 3.5 GB. T3 lists over 5,000 threads on a machine that has been in use for a few months, most of them subagents and settled ones, in one answer of about 14 MB. Dusk reads, compares, stores and sends far more of that than a person sees.

## What Changes

- A measuring script builds a made-up Dusk of that size, with a stand-in T3 and a month of use, and prints processor time, memory, page times and sizes. The numbers before and after are in `design.md`.
- The server does no work for pages that are not there, and does not repeat work whose input did not change.
- A page gets the full state once, then only what changed. A page that reads slowly never makes the server pile up copies for it.
- The page draws what is on the screen and redraws only what changed. Typing in the reply box redraws the reply box.
- Files, answers and updates are sent compressed, so a phone over a slow link loads less.
- Rows, logs, media and backups that grow for ever get a limit.
- A test counts the work of a sync and of an update on a large made-up inbox and fails when it grows a lot.

When a card appears, closes, sends an alert or sorts does not change.

## Capabilities

### New Capabilities
- `large-inbox-speed`: Dusk stays quiet, small and quick with 5,000 threads.

### Modified Capabilities

## Impact

- `server/src/index.ts`, `sync.ts`, `db.ts`, `collectors/`, `t3-host/`, the live event stream in `packages/shared` and `web/src/`, the lists and the reply box in `web/src/components/`, new files in `scripts/`, and tests.
- What Dusk asks T3 for is the work of another change, `keep-linked-machine-threads`.
