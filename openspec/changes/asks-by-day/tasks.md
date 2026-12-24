## 1. Shared Contract and Schedule Rules

- [x] 1.1 Add `packages/shared/src/contracts/needed.ts` and `needed.schema.ts`, wire `Needed` onto `NeedsOperatorItem` in `types.ts` and `schemas.ts`, and update `package.test.ts`
- [x] 1.2 Implement `packages/shared/src/when-needed.ts` for day headings, timezone conversion, date-only handling, `by`/`from` semantics, multi-item earliest-day lookup, Today vs No date undated classification, next-needed summary line and midnight timing; export from `package.json`, `index.ts` and `README.md`
- [x] 1.3 Wire `packages/shared/src/sorting.ts` (`getNearestDueMs`, `formatDueChip`, `sortOpenCards`, `groupOpenCards`) and `packages/shared/src/badges.ts` (`computeRailBadges`) to `when-needed.ts`

## 2. Needs You Queue and Midnight Rollover

- [x] 2.1 Update `web/src/lib/urgency.ts` and `web/src/components/decision/logic.ts` so every open decision item formats its own `needed` or deadline without fake clock times
- [x] 2.2 Update `web/src/components/inbox/InboxQueue.tsx` with day-heading tones, urgent pills on undated urgent cards, and the calm "Nothing needs you today" banner above future headings
- [x] 2.3 Update `web/src/components/InboxView.tsx` and `web/src/App.tsx` so local midnight advances the clock automatically while keeping queue order steady while pointer, touch or keyboard focus is on the queue

## 3. Checks and Documentation

- [x] 3.1 Add unit tests with fixed clocks and time zones (Karachi to Istanbul, after midnight, date-only without `00:00`/`18:00`, `from` vs `by`, multi-item advancement, undated Today vs No date, Overdue+Today badge count, midnight steady order)
- [ ] 3.2 Update `scripts/e2e-smoke.mjs`, `DESIGN.md` and `docs/features.md`, and capture wide, phone and dark screenshots on GitHub
