## Why

The first stranger left setup sure that alerts were on. They were off.

- The last screen shows two kinds of alerts picked, quiet hours switched on and "Only real blockers reach your phone". No button asks for this browser, and the browser never asks.
- In Chromium the switch in Settings fails with "Push subscription endpoint must be a standard HTTPS browser push service". Above it stands that alerts "stopped coming", though none ever came. Chromium of the Linux systems, Chrome Beta and Vivaldi take their alerts from `jmt17.google.com`, which Dusk does not know.
- Runs with real browsers showed one more fault. Google answers 410, "unsubscribed or expired", for the first seconds after a sign-up, also in plain Chrome. Dusk then forgets the browser, so an alert right after the press ends alerts for good.
- Edge asks with a crossed-out bell beside the address and nothing else. It tells the page within seconds that nobody answered, and takes the bell away after 18.
- Firefox on a Mac gave no answer for three minutes when the page asked, right after Firefox had started, what it was signed up with. The page stood at "Checking this browser" with no button.
- Until a person answers macOS, no alert of Chrome, Edge or Firefox shows on a Mac. macOS asks about each browser once, on a card in the top right corner that does not look like a question. For an app of its own, as Chrome installs one or Safari adds it to the Dock, that card is the only question.
- Safari on a Mac knows a page by its name without the port. When another page at `127.0.0.1` has alerts already, Safari blocks Dusk there, also after "Allow".
- Dusk sent its alerts with normal urgency. Apple and Google say that they may hold such an alert back while a phone or a computer saves power.
- A second alert with the tag of one that still stands replaces it in silence on a Mac and on Windows. A person who missed the first test sees nothing of the second.

## What Changes

- The last screen says whether alerts are on in this browser. One press turns them on, the browser asks, and one test alert comes by itself. The words the operator chose for that screen stay.
- Until a browser of the person's gets alerts, the screen says that the kinds of alert and the quiet hours count once alerts are on.
- Setup, Settings and a phone use one hook and one set of words: what the browser waits for, whether the test came, what to do when nothing shows, and what to do where alerts cannot work. That covers a private window, a page over http, an iPhone that needs Dusk on its Home Screen, a browser that blocks alerts, Brave with its push service off, and a browser whose service Dusk does not know.
- A yes counts whenever it comes. When the person allows notifications after the browser gave up asking, alerts turn on by themselves, also when setup is over or the page was loaded again by then. While the browser asks, the button still works, so a question that was clicked away comes again.
- The server's list of push services gets `jmt17.google.com`, that one name and no other of Google's. Nobody can make the server send to any address that is not on the list.
- A push service that does not know a browser yet is asked again, and the browser is not forgotten for it.
- An alert goes out as urgent.
- An alert rings again when one with the same tag still stands.
- The newest press counts. Whoever switches alerts off while the browser signs up has them off afterwards.
- The page waits ten seconds at most for what the browser is signed up with, and three where it says that nobody allowed alerts. A sign-up may take a minute.
- The browser's own sign-up counts more than the permission it reports. An iPhone reports none on a page that an alert opened, though alerts are on.
- A sign-up that failed leaves nothing behind, so the page says "Off" and not that alerts stopped. It says "Off" also in a browser that lets no page work in the background, where it said that it could not check.

## Capabilities

### New Capabilities

### Modified Capabilities
- `onboarding`: the last screen turns alerts on.
- `command-inbox`: one press turns alerts on in every usual browser, with a test alert.

## Impact

- `server/src/services/push.ts`: the list, new sign-ups and the test. `server/src/alert-routes.ts`: the words of a refusal.
- `web/shell/sw.js`: an alert rings again, and a page hears that it was shown.
- `web/src/hooks/useBrowserAlerts.ts`, `web/src/hooks/useRenewedAlerts.ts`, `web/src/lib/browser-push.ts`, and `web/src/lib/alert-words.ts` (new).
- `web/src/components/onboarding/`: `BrowserAlertsRow.tsx` (new), `QuietHoursMobileStep.tsx`, `OnboardingFlow.tsx`, `onboarding.css`. `web/src/App.tsx` hands over what the row needs.
- `web/src/components/settings/AlertsSection.tsx`, `web/src/components/access/HomeScreenSteps.tsx`.
- `docs/features.md`, `docs/access.md` and the README's list of what setup does.
