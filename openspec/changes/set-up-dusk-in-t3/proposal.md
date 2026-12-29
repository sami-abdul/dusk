## Why

Last night's trial put Dusk into the window of T3's desktop app, with a command that fetches T3's source and builds it: git, npm, up to 5 GB and some minutes, and again after each update of T3. A person who is not at home in a terminal cannot do that, and nobody wants to do it four times a day.

## What Changes

- Settings has a part "Dusk in T3" with one thing to press at a time: set it up, copy the path, take it away.
- `scripts/inside-t3.sh` takes a ready build for the exact version of T3, checks it and puts it in place. It builds here only with `--build`, or when there is no ready one and the person says yes. The button runs the same command.
- T3's window tells Dusk which version runs and which comes next. Dusk fetches the build ahead and puts it in place right after the window opened, or on a press.
- A Dusk on another computer shows the one command for the computer with T3's app.

## Capabilities

### New Capabilities

- `inside-t3` goes on from the change `dusk-inside-t3`: how it is set up, kept in step and taken away.

## Impact

- `scripts/inside-t3.sh`, `scripts/lib/inside-t3.mjs`, `scripts/lib/inside-t3-folder.mjs`, and a new `scripts/lib/inside-t3-ready.mjs`.
- `server/src/inside-t3/`, with four routes that only this computer can use.
- `web/src/components/settings/InsideT3Section.tsx`, `web/src/lib/inside-t3-window.ts`.
- `docs/t3.md`, `docs/settings.md`, `README.md`.
- Dusk asks GitHub for the list of builds, only once a person set this up.

## When this was filed away

Filed on 29 December. A run that was cut off and a file of the person's stand in "T3's interface with one more entry", which covers both ways to a build.
