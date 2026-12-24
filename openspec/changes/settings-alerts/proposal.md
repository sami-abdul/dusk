## Why

Setup asks when Dusk may alert a person and saves the answer. Afterwards nothing in Settings can change it: quiet hours and the kinds of alert can only be read, and alerts cannot be turned off. Quiet hours of 22:30 to 07:15 are used and shown as 22:00 to 08:00, because they are kept as whole hours of Pakistan time. The page does not say whether this browser gets alerts. An iPhone or Safari never gets one: Apple refuses the contact address Dusk signs its alerts with, and Dusk does not say so.

Two more faults meet a person on the first day. Settings saves new quiet hours without the zone of the browser, and hours nobody saved yet use the offset the server had when it started, so a person elsewhere gets silence at the wrong hours. And an agent that waits for "approve the staging deploy" never alerts anybody: an ask with "merge", "pull request", "staging" or "deploy" in it gets a kind of card that the alert rule leaves out.

## What Changes

- Settings has an "Alerts" part: a switch for this browser, the two kinds of alert, and quiet hours with their times. A change counts at once, in every window and after a restart.
- Quiet hours keep their minutes. Settings shows the times that were saved, and names their time zone when the browser is in another one.
- Quiet hours are kept with the time zone, by name, of the browser they were changed in, with every change, and are counted on the clock of that zone. Summer time moves with them. Hours from an earlier version keep meaning what they meant.
- An ask alerts because a person has to answer it, whatever words are in it, here and on a linked computer. A pull request or an issue that is only listed stays quiet, and so do the asks that already waited when Dusk was updated.
- When this browser cannot show alerts, the page says why and what to do: alerts are blocked, the address is not secure, or an iPhone needs Dusk on its Home Screen first.
- The alerts carry a contact address on a real domain, which Apple accepts.
- A browser gets alerts for what comes after it was turned on. Today it gets one for every card that waits, 22 at once from an inbox with 34 cards. The same holds for a kind of alert that is turned on again.
- "Send a test" sends to this browser only. When it does not get through, the page says who refused it and why.
- A browser that was signed up with an earlier Dusk on the same address can be turned on again. When alerts stopped reaching a browser, Settings asks the server and says so, in place of the hint that they may not come.
- A pressed alert opens its card at the address the browser itself uses, not at the one the server was set up with.
- The line about speech says what it is for and how to set it up, in place of the name of a model.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: quiet hours and alert kinds can be changed in Settings, alerts can be turned on and off for a browser, and an alert that is refused is reported.

## Impact

- `server/src/onboarding/quiet-hours.ts`, `server/src/onboarding/store.ts`, `server/src/services/push.ts`, a new `server/src/alert-routes.ts`, and the snapshot. `quietHours` takes the place of `quietHoursPkt` in the server's settings; a settings file keeps the name it had.
- `web/src/components/settings/`: `AlertsSection.tsx`, `VoiceSection.tsx`, `ToggleSwitch.tsx`; `web/src/hooks/useBrowserAlerts.ts` and `useRenewedAlerts.ts` and `web/src/lib/browser-push.ts` in place of `usePushNotifications.ts`; `web/src/components/AutomationSettingsView.tsx`
