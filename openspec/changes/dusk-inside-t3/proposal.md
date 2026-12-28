## Why

People who work in T3's desktop app all day switch to a browser to see Dusk. T3 lets a person use an interface they built themselves, so Dusk can stand in the same window. This is a trial on one computer. Nothing is listed or offered.

## What Changes

- Dusk's page may stand in a frame of T3's desktop app and of nothing else.
- A press on a T3 thread in that frame opens the thread in the same window.
- A command builds T3's own interface with one more entry, from the version of T3 that is installed, and names the folder to give to T3.

## Capabilities

### New Capabilities

- `inside-t3` covers Dusk in the window of T3's desktop app.

## Impact

- `server/src/index.ts`: what a page tells the browser about frames.
- `web/src/lib/inside-t3.ts`: how the page speaks to the window around it.
- `scripts/inside-t3.sh`, `scripts/lib/inside-t3.mjs`, `scripts/inside-t3/`: the command, and what it adds to T3's interface.
