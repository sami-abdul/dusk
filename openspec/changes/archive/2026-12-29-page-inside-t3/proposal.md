## Why

In the window of T3's desktop app Dusk shows a side bar of its own next to T3's, so the open card has no room beside the list. It is light in a dark window, and T3 hears nothing of what waits.

## What Changes

- In T3's window Dusk has one slim row in place of its side bar, and the list and the card stand side by side in a much smaller window.
- Light and dark are T3's, from the first picture on.
- Dusk tells T3's window how many requests wait, which pages it has, and what newly needs the person while they look at something else there.
- A computer is told once: where a browser on it gets Dusk's notifications, T3's window shows none.

In a browser and on a phone nothing changes.

## Capabilities

### New Capabilities

- `inside-t3` gets what Dusk's page does in the window of T3's desktop app. The change `dusk-inside-t3` adds the capability itself.

## Impact

- `web/src/lib/inside-t3.ts`, `web/index.html`: what the page and the window say to each other, and the first picture.
- `web/src/App.tsx`, `web/src/components/inside-t3/`: the row, and the notices for T3's window.
- `web/src/index.css`, `web/src/hooks/usePhoneLayout.ts`: the widths at which the page changes its shape in there.
- `server/src/services/page-alerts.ts`, `server/src/services/push.ts`: which browsers are on the same computer.

## When this was filed away

Filed on 29 December. A notice while Dusk's page is in front, and one that was dealt with elsewhere, stand in `inside-t3-window`, which decides on them. That page also says that a press on a notice opens the card, so "Open leads to the request" has gone from here.
