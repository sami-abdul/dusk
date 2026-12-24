## Why

Somebody who never saw Dusk before updated it twice while its page was open.

- For the 14 seconds in which the update changes over, the page said "Dusk is not running" and gave a command that starts it. They would have typed it, in the middle of the update.
- Then the page went on as if nothing had happened. Only the terminal said "reload it". A page of the version before shows errors for every request that changed since, and it stays that way until somebody reloads it. That can be days on a phone, where an app on the home screen has no reload button.

## What Changes

- When the update command stops Dusk, the server tells every open page before it closes. The page then says that Dusk is being updated and comes back by itself, and shows no command. A page that is reloaded meanwhile says the same.
- When Dusk is back, the page asks whether it is still made of the files that Dusk gives out. When it is not, it loads itself anew, as soon as that takes nothing from anybody: nothing typed, attached, selected or picked and not saved, no window open, nothing on its way, and no press for thirty seconds. It comes back to the same screen and says which version runs.
- Until then the line on top says that Dusk runs another version, with a button that reloads at once. Text typed in a reply is kept then too.
- The same holds after `update.sh --back`, and after a build by hand in a git checkout.
- The update command no longer asks the person to reload the page.

An update from a version older than this one still shows the old words once: the page and the server that would say the new ones are not there yet.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: the page says when Dusk is being updated, and then takes the version that runs.

## Impact

- `server/src/live-pages.ts`, `server/src/build-info.ts`, `server/src/index.ts`.
- `web/src/lib/away.ts`, `web/src/lib/away-words.ts`, `web/src/lib/dusk-about.ts`, `web/src/lib/live-events.ts`, `web/src/lib/reach.ts`, `web/src/lib/newest-page.ts` (new), `web/src/lib/location-links.ts`, `web/src/lib/chunk-recovery.ts`.
- `web/src/App.tsx`, `web/src/components/away/AwayStrip.tsx`, `web/src/components/away/away.css`, `web/src/components/AutomationSettingsView.tsx`, `web/src/components/CommsView.tsx`, `web/src/components/comms/useAskedConversation.ts`, `web/src/components/settings/TidyingPlanSection.tsx`, `web/src/components/whatsapp/useWhatsApp.ts`, `web/src/hooks/useVoiceRecorder.ts`.
- `web/shell/away.html`, `web/vite/brand-shell.ts`.
- `scripts/lib/update.mjs`, `README.md`, `DESIGN.md`, `docs/running.md`.
- The tests of these parts: `server/src/__tests__/about.test.ts`, `server/src/__tests__/live-pages.test.ts`, `server/src/__tests__/update-command.test.ts`, `server/src/__tests__/fixtures/small-product.ts`, `web/src/lib/__tests__/away.test.tsx`, `web/src/lib/__tests__/location-links.test.tsx`, `web/src/lib/__tests__/newest-page.test.tsx` (new), `web/src/components/comms/__tests__/screen.test.tsx`, `web/src/components/settings/__tests__/tidying-plan-section.test.tsx`, `web/src/components/whatsapp/__tests__/useWhatsApp.test.tsx`.
- The two checks with the real program, `scripts/e2e-smoke.mjs` and `scripts/ci/try-commands.mjs`.
