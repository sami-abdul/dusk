## Context

A program may replace several megabytes every second. Most installations have no file.

## Goals / Non-Goals

Keep requests quick and preserve usable rows. Sending answers and drawing the page come later.

## Decisions

Check the opened file every 30 seconds with the Mac permission guard. Compare file number, size and modification time. Check changed contents in a worker and keep the response text per server. Announce the time and revision through the existing live snapshots. Add Health information there only, outside alert collection.

## Risks / Trade-offs

A list can lag by one check. The last good list lives in memory and a restart loses it if the file is still bad.

## Files

- `packages/shared/src/contracts/flow.ts`, `packages/shared/src/contracts/flow.schema.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts` and `packages/shared/src/alerts.ts` define what pages receive and what can alert.
- `server/src/config.ts`, `server/src/types.ts`, `server/src/adapters/flow.ts` and `server/src/flow/` read the file. `server/src/index.ts` and `server/src/sync.ts` serve the result.
- `server/src/__tests__/flow-list.test.ts`, `server/src/__tests__/flow-file.test.ts` and `server/src/__tests__/flow-api.test.ts` cover those paths.
- `packages/shared/README.md`, `docs/flow.md`, `docs/settings.md` and `README.md` explain the contract and setting.
