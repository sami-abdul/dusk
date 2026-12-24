## Why

Large enough for a finger is not yet made for one. A phone's keyboard has no Shift+Return, so the Return key sent an answer that was half written. The first row of every list was blue on a phone, as if somebody had chosen it. The microphone was grey where dictation is not set up, and a finger never sees the reason, which is in a tooltip. Search cut each result after twelve letters, and a tracker row in a card kept one letter of its title. A pull at the top of a list loaded the page again. "Open in T3" did nothing, because only T3's app for computers takes that link. And the back gesture left the app from anywhere: from a card, a menu, Settings.

## What Changes

- With a finger, Return writes a new line in a reply. The button sends. Command or Control with Return on a keyboard that is attached still sends.
- A list marks the open card only where the card stands beside it.
- Where dictation is not set up, a finger finds no microphone.
- On a phone a search result shows two lines of its title, and a tracker row in a card gives the title and the buttons a line of their own.
- The tab of the inbox has the name of its screen, "Needs you".
- A notice about the card on the screen has no "Open card".
- A pull at the top of a list does not load the page again.
- In the picture viewer two fingers zoom, and a swipe goes to the next picture or closes it. A notice stays on the part of the page that an iPhone shows above its keyboard.
- "Open in T3" on a phone or a tablet opens T3's phone app, or T3's page. Before, a press did nothing there.
- The back gesture closes what is open, one thing at a time, then goes to the inbox, and leaves only from there.

## Capabilities

### New Capabilities
- `phone-in-the-hand`: how the app answers a phone's keyboard, its gestures and its narrow screen.

### Modified Capabilities

## Impact

- `web/src/components/composer/PromptComposer.tsx`, `web/src/components/comms/WhatsAppComposer.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/components/inbox/`, `web/src/components/CardGlassToaster.tsx`, `web/src/App.tsx`, `web/src/touch.css`.
- For the back gesture: `web/src/hooks/useBackLayer.ts` and each thing that opens over the page.
