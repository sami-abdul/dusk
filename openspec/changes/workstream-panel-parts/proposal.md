## Why

A press on a workstream unfolded its tasks and pull requests in the middle of the list. With forty pull requests the rest of the list was gone, and what needs the person stood in a corner of a narrow panel, under what the work is about.

## What Changes

- A press on a workstream shows in the panel what needs the person there. Nothing unfolds, and no line of the list moves.
- The panel has parts with a switch: **Needs you**, **Pull requests** and **About**. It shows only parts that have something in them, and opens on the first one.
- A button on each row says how many pull requests are open there and lists all of them in the panel, what needs something first, each with who reviews it and when it last moved.
- A small arrow on each row unfolds the tasks, and only them.
- The panel is wider, and its edge can be pulled. The browser keeps the width.
- Whoever is known only by a login is called by it with a big first letter.
- A bubble comes up over a text only while some of it is cut off.

This change is archived after `workstreams-page`, whose requirements it alters.

## Capabilities

### New Capabilities

### Modified Capabilities
- `workstreams-page`: what a press, the arrow and the button of a row do, and what the panel shows.

## Impact

- `web/src/components/workstreams/`: the row, the panel with its parts and its edge, and the keys.
- `web/src/lib/workstreams-list.ts` and `workstreams-words.ts`: whose turn a pull request is, and the words for it. `web/src/lib/cut-text.ts`.
- `server/src/workstreams/found/people.ts`: how a login is called.
- `docs/features.md`, `docs/shortcuts.md`, `DESIGN.md`.
