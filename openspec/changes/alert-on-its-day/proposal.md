## Why

Needs you shows what can wait under the day on which the person is needed. The alerts knew nothing of that day. An ask for Tuesday alerted on Friday, when it came, and on Tuesday nobody said a word. The same for one that the person moved to Tuesday themself.

## What Changes

- An ask that is for a later day alerts on that day, once. It says nothing when it comes, and nothing before that day.
- With a time from which on the person is needed, the alert comes at that time. With a day alone or a deadline it comes at 09:00 on the person's clock. What has to be done before ten alerts at 18:00 on the evening before, and at once when it comes after that. In the quiet hours it waits for their end, as every alert does.
- Asks whose alert comes at the same moment are one alert that names them.
- An ask that was answered, dismissed or moved to another day in the meantime does not alert. One that was moved alerts on its new day.
- A server that was off at that moment alerts once it runs again.
- Where the quiet hours would hold the alert of the morning until the deadline is near, it comes on the evening before as well, and as the ask comes when they cover that evening too.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: when an ask for a later day alerts, and what the alert says.

## Impact

- `packages/shared/src/when-needed.ts`: the words "Needed today, 14:00" for a card.
- `packages/shared/src/contracts/page-alerts.ts`: an open page hears which cards are not new but have reached their day.
- `server/src/services/alert-days.ts` (new), `push.ts`, `page-alerts.ts`, `server/src/sync.ts`: when the alert goes out, what is noted for it, and one alert for several.
- `web/src/components/NewCardNotices.tsx`, `web/src/hooks/usePageAlerts.ts`, Settings and `docs/features.md`: the notice in the page, and the sentence about it.
