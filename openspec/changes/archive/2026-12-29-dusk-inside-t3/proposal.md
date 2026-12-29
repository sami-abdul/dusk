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

## When this was filed away

Filed on 29 December together with the later changes about T3's window. The command takes a ready build now and builds only when it is asked to, so the texts say that. What two of these changes said stands once: a press on a T3 thread in "Links from T3's window", a Dusk that does not answer in "Dusk is found when T3 runs", a version of T3 that the entry does not fit in "A version of T3 that the pieces do not fit" in `inside-t3-window`, and a run that was cut off or met a file of the person's here. The sign-in there has a cookie of its own by now, so the sentence that it stays as it is has gone.
