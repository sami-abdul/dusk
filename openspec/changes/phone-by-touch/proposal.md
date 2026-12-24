## Why

Dusk is used on a phone with a finger, and most of it is built for a mouse. At 390 by 844 pixels 121 different things to press are smaller than a fingertip: the buttons of the top bar have 28 by 28 pixels, menu rows 32, switches 40 by 24. Text of 10 to 11.5 pixels stands on every screen. An iPhone zooms into 13 fields when they are pressed, because their letters are smaller than 16 pixels, and stays zoomed in. On the Home Screen nothing but the tab bar keeps clear of the notch, the round corners and the home bar.

An open card and Comms were made for a thumb already. The rest was not.

## What Changes

- With a finger, every button, menu row, choice and field is at least 44 pixels high. `DESIGN.md` says so for an open card and for Comms, and now it holds everywhere. The filter of the top bar, a glass control, has 40.
- With a finger, no text is smaller than 12 pixels, and the text of a field has 16, so an iPhone does not zoom.
- The page uses the whole screen of a phone. What can be read or pressed keeps clear of the notch, the round corners and the home bar.
- With a finger, the button for keyboard shortcuts and the key caps in the side bar are gone.
- On a phone that lies on its side, the heading of the list, its tabs, its filter and "Select" share one line. Before, there was room for one card below them.
- The tabs of Settings fit one line on a phone.
- With a mouse every size stays as it is, at any width. Only the tabs of Settings lose their pictures in a window of 480 pixels or less.

## Capabilities

### New Capabilities
- `touch-sizes`: how large things to press and to read are for a finger, and what they keep clear of.

### Modified Capabilities

## Impact

- New: `web/src/touch.css`, `web/vite/least-text.ts`.
- `web/src/hooks/useMediaQuery.ts` asks for a finger where a component has to know.
- `web/vite.config.ts`, `web/index.html`, `web/src/main.tsx`, `web/src/App.tsx`.
- A few places that keep a small look or cover the whole screen, and `DESIGN.md`.
