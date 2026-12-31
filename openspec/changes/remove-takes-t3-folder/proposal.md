## Why

Removing Dusk leaves a copy of T3's interface on disk even after T3 has gone back to its own. The copy can take hundreds of megabytes. Deleting it while T3 still uses it would leave its window blank.

## What Changes

Show the size of the default interface folder before asking for confirmation. Remove Dusk's files there only when T3 reports it uses something else. Tell the person when the folder must stay.

## Capabilities

### Modified Capabilities

- `update-command` removes an unused interface when removing Dusk.

## Impact

The removal command, the server's read of T3 settings, command tests and the removal instructions. No changes to T3 or its files.

- `scripts/lib/remove.mjs` and `scripts/lib/settings.mjs` check the selected interface before deleting settings.
- `scripts/lib/inside-t3-folder.mjs` and `scripts/lib/inside-t3.mjs` share the checks for a busy build and personal files.
- `scripts/lib/t3-data.mjs` and `scripts/lib/t3-data.d.mts` provide the same rules to the commands, `server/src/config.ts` and `server/src/adapters/t3-frontend.ts`.
- `server/src/__tests__/move-and-remove.test.ts` covers removal. `README.md` and `docs/running.md` tell the person what stays.
