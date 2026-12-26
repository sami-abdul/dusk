## Why

Dusk has one switch for alerts: on or off. Three things are missing.

- While Dusk is open and in view, a new card gets the system's notification or nothing. In a private window, over plain http and in a browser that blocks notifications it is nothing.
- Nobody chooses whether an alert makes a sound. The browser and the system decide, and they differ. Chrome on a Mac never plays one. Safari on a Mac plays none, because it wants to be told outright. Chrome on Windows and an iPhone always play one.
- A person who has Dusk in front of them on one device gets the notification on it all the same. One who answers a card on the phone still hears it from a laptop that wakes later.

## What Changes

- Settings and the last screen of setup have one choice: "Off", "Notifications" and "Notifications with sound". Whoever has alerts on today keeps them, as "Notifications".
- While Dusk is in view, a card that newly needs the person comes as a notice at the top right, with its title, its workstream and "Open". Several at once are one notice that says how many. The card on the screen gets none, and neither does what the person did themself.
- A window that the person works in shows the notice alone. Everywhere else the system's notification comes as today.
- "Notifications with sound" plays one short sound that Dusk makes in code, once for a burst and in one window, never in the quiet hours. "Play it" beside the choice lets a person hear it. "Notifications" is silent, the system's notification included.
- The choice says what this browser does with the sound, where that is less than a person expects. In Chrome or Edge on a Mac that is: it rings while Dusk is open in a tab, and when it is closed the notification comes without a sound.
- A browser that allows no sound before the first press on a page gets it with that press. When a sound was due before it, the next look at Dusk says so once, with a button that allows it.
- The server decides about each card once. It asks the open pages first, reads the card again, and then sends to the browsers that nobody has in front of them. A card that was answered in the meantime alerts nobody.
- Only a press on the choice asks the browser for its permission. The notice in the page needs none, so it also comes where the browser gives none, and the page says that it comes only while Dusk is open.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the choice, the notice in the open page, the sound, and who hears of a card.
- `onboarding`: the last screen has the same choice.

## Impact

- `packages/shared/src/types.ts` and `packages/shared/src/contracts/`: the event for open pages and their answer.
- `server/src/services/page-alerts.ts` (new), `server/src/services/push.ts`, `server/src/live-pages.ts`, `server/src/alert-routes.ts`, `server/src/index.ts`, `server/src/sync.ts`, `server/src/db.ts`: a column for the sound of a browser's sign-up.
- `web/shell/sw.js`: silent or not, and a look at the card before it rings.
- `web/src/lib/alert-sound.ts`, `web/src/lib/alert-choice.ts`, `web/src/hooks/usePageAlerts.ts`, `web/src/hooks/useSoundHeld.ts`, `web/src/components/AlertChoices.tsx` and `web/src/components/NewCardNotices.tsx` (new).
- `web/src/components/settings/AlertsSection.tsx`, `web/src/components/onboarding/BrowserAlertsRow.tsx`, `web/src/hooks/useBrowserAlerts.ts`, `web/src/lib/alert-words.ts`, `web/src/lib/live-events.ts`, `web/src/App.tsx`.
- `DESIGN.md`, `README.md`, `docs/features.md`, and the specs of `settings-alerts` and `alerts-for-a-newcomer`, which speak of the switch that the choice replaces.
