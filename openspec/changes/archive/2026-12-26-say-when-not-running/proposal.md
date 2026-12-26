## Why

When Dusk stops, or its computer sleeps, the page hardly says so.

- Only the space above the reply box says something: "Live updates are paused until the server stream reconnects." Every other screen, setup included, goes on showing the old list as if it were true.
- A button answers with the browser's own words, "Failed to fetch".
- Opening or reloading the page gives the browser's own error page. It does not name Dusk, and it does not look again.
- On the computer that runs Dusk, the page says "You are offline, messages cannot send" as soon as the wifi is off, although Dusk still answers there.
- A screen that nobody opened before Dusk stopped does not open: its part of the page is loaded on the first press only. What failed to load then stays failed until somebody presses "Try again".

## What Changes

- One line on top of every screen, setup and windows included, says that Dusk is not running, or that its computer does not answer, and from when the things on the page are. It says that the page carries on by itself.
- On the computer that runs Dusk the line also has the command that starts it again.
- While Dusk is away the page looks for it every two seconds, and at once when the person comes back to the page or the network returns. It then loads everything again by itself.
- A page that was asleep, as on a phone in a pocket, checks its connection when it is looked at again, and does not show an old list as new.
- A request that got no answer says "Dusk is not running" or "Dusk does not answer" wherever its error is shown. The 502 of a proxy such as Tailscale Serve counts as no answer.
- Every part of the page loads two seconds after the Inbox, so each screen and window still opens while Dusk is stopped. What a screen could not load, it loads as soon as Dusk answers.
- Opening or reloading the page while Dusk is stopped shows a page of Dusk's own with the same words and the command, which opens Dusk as soon as it answers. The browser keeps this page from an earlier visit.
- A page that takes longer than eight seconds to load, as on a slow phone, says that it is still loading. Until now it said that Dusk could not load, with a button that starts the wait again. The button now comes after thirty seconds, or at once when the page really could not load.

A phone that opens Dusk over plain http keeps the browser's own error page: browsers keep a page only for https and for the computer itself.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the page says when Dusk does not answer, and carries on by itself.

## Impact

- `web/src/lib/away.ts`, `away-words.ts`, `reach.ts`, `dusk-about.ts`, `dusk-computer.ts` and `web/src/components/away/` (new).
- `web/src/lib/live-events.ts`: the live connection can be started anew without stopping what is loading.
- `web/src/lib/chunk-recovery.ts` and the screens that load something: Workstreams, Comms, Settings, the tools, the setup steps and the messages of a thread. `web/vite.config.ts` writes one stylesheet instead of one for each part.
- `web/src/App.tsx`, `web/src/main.tsx`, `web/src/lib/api.ts`, `pr11-api.ts`, `connectors-api.ts`, `web/src/components/restart/restart-toast.tsx`, `web/src/components/onboarding/onboarding-api.ts`, and the notices of the reply box in `web/src/components/composer/`.
- `web/index.html`, `web/shell/sw.js`, `web/shell/away.html` (new), `web/vite/brand-shell.ts`.
