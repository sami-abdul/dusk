## Why

The last screen of setup shows things that do not exist.

- A code to scan "with the Dusk app", three store badges and a countdown. There is no app, so the code opens nothing.
- An alert on a phone with Approve, Speak and Snooze. A real alert has no buttons: a press opens the card.
- Three small counters on the phone's screen. There are no such widgets.

After setup a reminder in the side bar leads to the same code. A person who follows it is stuck on their first day.

## What Changes

- The screen says how Dusk really gets on a phone: open its address in the phone's browser, put it on the Home Screen, turn on alerts there. The address is shown to copy.
- When no address of this Dusk reaches a phone, which is so on a new install, one line says what is needed and where the README explains it.
- The phone in the picture shows an alert as it really looks.
- The reminder in the side bar says "Dusk on your phone" and opens the same steps.
- Settings names the button that turns alerts on as the steps do: "Turn on alerts", under "Alerts and voice".
- The two kinds of alert are named as questions, approvals and sign-ins, and failed runs and broken connections.

The code for a phone comes back when it opens something: see the change `phone-sign-in`. The server's routes for codes stay for it.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the last screen offers only what exists.

## Impact

- `web/src/components/onboarding/`: `QuietHoursMobileStep.tsx`, `PhoneSteps.tsx` and `PhoneReminder.tsx` (new, in place of `MobilePairQr.tsx` and `MobilePairPill.tsx`), `phone-address.ts` (new), `onboarding.css`.
- `web/src/App.tsx` hands over the address.
