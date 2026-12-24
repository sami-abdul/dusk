## Why

Needs you shows what can wait under the day on which the person is needed. The alerts knew nothing of that day. An ask for Tuesday alerted on Friday, when it came, and on Tuesday nobody said a word. The same for one that the person moved to Tuesday themself.

## What Changes

- An ask that is for a later day alerts on that day, once. It says nothing when it comes, and nothing before that day.
- With a time from which on the person is needed, the alert comes at that time. With a day alone or a deadline it comes at 09:00 on the person's clock, and an hour before a deadline that is earlier than ten. In the quiet hours it waits for their end, as every alert does.
- Asks whose alert comes at the same moment are one alert that names them.
- An ask that was answered, dismissed or moved to another day in the meantime does not alert. One that was moved alerts on its new day.
- A server that was off at that moment alerts once it runs again.
- An ask alerts when it comes, as before, where the alert of its day could miss the deadline: when the hour before it is in the quiet hours.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: when an ask for a later day alerts, and what the alert says.

## Impact

- `packages/shared/src/when-needed.ts`: the words "Needed today, 14:00" for a card.
- `packages/shared/src/contracts/page-alerts.ts`: an open page hears which cards are not new but have reached their day.
- `server/src/services/alert-days.ts` (new), `push.ts`, `page-alerts.ts`, `server/src/sync.ts`: when the alert goes out, what is noted for it, and one alert for several.
- `web/src/components/NewCardNotices.tsx`, `web/src/hooks/usePageAlerts.ts`, Settings and `docs/features.md`: the notice in the page, and the sentence about it.
