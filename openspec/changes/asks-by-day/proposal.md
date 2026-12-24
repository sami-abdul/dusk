## Why

Needs you used to list every open card under Due, Urgent and Waiting. A request moved to a later day stayed in the top Due group alongside overdue work and counted in the sidebar badge for today, making it hard to see when the person is actually needed next.

## What Changes

- Open cards in Needs you are grouped by when the person is needed, in the person's own clock and time zone: `Overdue`, `Today`, `Tomorrow`, one heading per later day that holds a card (`Tue 29 Dec`), one heading per month from the third week onward (`January`), and `No date` last. Each heading carries its count, and empty headings are omitted.
- `Today` also holds undated work that holds something up right now (an agent stopped and waiting for an answer, a failed run, a broken connector or sign-in alert, or an urgent card). `No date` holds only undated work that holds nobody up (a pull request review without a date, an offer, a linked tracker item without a date, or an ask marked as an offer).
- A card with several open items stands under the earliest day on which an unanswered item is needed, and each item shows its own day. When the first item is answered, the card moves to the next unanswered item's day.
- Within each heading, cards sort by clock time first (timed before date-only within the same day), then priority, then oldest ask first.
- A page left open overnight advances at local midnight so cards for the new day move up on their own, while keeping the list steady while a pointer, touch or keyboard focus rests inside the queue.
- The Needs you count in the sidebar, on the phone bar and in the tab title counts Overdue and Today only. Future-day and No date cards appear under their headings without inflating today's number.
- When no card is overdue or needed today, the open list shows one calm line at the top naming the next dated ask (`Nothing needs you today. Next: Tue 29 Dec, 08:00, <title>.`), or `Nothing needs you today.` when only undated cards remain.
- A day without a specific clock time is shown as a day only, never as `00:00` or `18:00`.
- A shared module `packages/shared/src/when-needed.ts` and the `Needed` contract in `packages/shared/src/contracts/needed.ts` serve Needs you, Workstreams, badges and alerts from one place.

## Capabilities

### New Capabilities

### Modified Capabilities
- `command-inbox`: Needs you queue grouped by day, shared `when-needed` rules, Overdue and Today badge count, calm next-needed summary line, and midnight rollover held steady under interaction.

## Impact

- `packages/shared/src/contracts/needed.ts`, `packages/shared/src/contracts/needed.schema.ts`, `packages/shared/src/types.ts`, `packages/shared/src/schemas.ts`: shared `Needed` and `NextNeeded` shapes on `NeedsOperatorItem`.
- `packages/shared/src/when-needed.ts` (new), `packages/shared/src/sorting.ts`, `packages/shared/src/badges.ts`, `packages/shared/src/index.ts`, `packages/shared/package.json`, `packages/shared/README.md`: single shared implementation of day buckets, sort order, date-only chips, next-needed line and midnight timing.
- `web/src/lib/urgency.ts`, `web/src/components/decision/logic.ts`, `web/src/components/inbox/InboxQueue.tsx`, `web/src/components/InboxView.tsx`, `web/src/App.tsx`: day headings, per-item day chips, calm empty-today banner, urgent pill on undated urgent cards, midnight clock timer and steady queue order while hovered or focused.
- `scripts/e2e-smoke.mjs`, `DESIGN.md`, `docs/features.md`, and unit tests with fixed clocks and time zones.
