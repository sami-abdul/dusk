## 1. Visual World, Fonts & Palette
- [x] 1.1 Install `@fontsource-variable/inter`, `@fontsource-variable/mona-sans`, and `@fontsource-variable/geist-mono`, import in `web/src/main.tsx`, and remove Google Fonts `Newsreader` from `web/index.html`
- [x] 1.2 Rewrite `web/src/index.css` with Nocturne (dark default) and Ice (cool light) tokens, `body::before` ambient radial aura, `data-queue-tone="urgent"`, urgency animations, and `prefers-reduced-motion` guard
- [x] 1.3 Update `web/public/icon.svg`, `web/public/manifest.json`, and `DESIGN.md` to match the Nocturne cool visual system

## 2. Urgency System & Accurate Rail Badges
- [x] 2.1 Create `web/src/lib/urgency.ts` (`getUrgencyStyle`, `formatDueChip`, `sortOpenCards`, `groupOpenCards`)
- [x] 2.2 Create `web/src/lib/badges.ts` (`computeRailBadges`, `getActionableHealthSummary`, `isSnapshotStale`) with unit tests verifying badge accuracy across workspaces, comms deduplication, and connector/re-auth-only Health

## 3. Simplified Chrome, Inbox Queue, Workstreams & Health
- [x] 3.1 Update `web/src/App.tsx` (dark default, synced `theme-color` and `data-queue-tone`, `layoutId="rail-active"`, `GlassCounter` rail badges, remove Subscriptions sidebar footer and permanent sync/hostname noise, alert banner only on actionable Health issues)
- [x] 3.2 Update `web/src/components/InboxView.tsx` queue styling, strict Urgent/Due/Waiting grouping, urgency capsule + glowing dot + due chip, spring animations, and remove buried-turn indicators/filters, kind chip row, redundant counts, and footer legend
- [x] 3.3 Simplify and restyle `web/src/components/WorkstreamsView.tsx` (grouped Blocked/Running/Waiting/collapsed Idle, drop compaction/quota/failover clutter and 3-column empty placeholders)
- [x] 3.4 Simplify and restyle `web/src/components/HealthView.tsx` (drop quota bars, batch failover, and tracker table; calm account auth summary, faulty connector repair cards, collapsed passing checks, tucked Push/Voice/Rules)
- [x] 3.5 Clean remaining `.font-editorial` usages in drawers/modals (`ActivityDrawer`, `CommandPalette`, `NewWorkstreamModal`, `ShortcutsModal`)

## 4. Verification & Visual Check
- [x] 4.1 Update `scripts/e2e-smoke.mjs` for Nocturne dark default, Ice light toggle, simplified views, and rail counters
- [x] 4.2 Run `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:ui`, strict OpenSpec validation, and inspect rendered screenshots (Nocturne dark, Ice light, Workstreams, Health, mobile `390x844`)
