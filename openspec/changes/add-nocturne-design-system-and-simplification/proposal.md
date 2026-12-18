# Change: Nocturne Cool Design System, Urgency Color Coding, Motion, Radical Simplification, and Trustworthy Rail Counters

## Why
Operator feedback flagged the current warm-beige aesthetic and cluttered UI:
1. The warm parchment light-default palette with editorial serif headings looked bland and lacked ambitious visual craft, cool colors, and purposeful motion.
2. Urgency lacked unmistakable color differentiation, and open queue sorting was polluted by score/buried heuristics rather than strict Urgent -> When needed by -> Elapsed order.
3. Buried-turn pills, filters, banners, subscription quota bars, 3-column empty workstream placeholders, and redundant count strips added cognitive noise.
4. Top-level left-rail badges ignored the active workspace filter, counted total workstreams instead of blocked streams, ignored inbound `needs_reply` comms items, and alarmed on agent-managed quota/fleet items.

## What Changes
- **Nocturne (dark default) + Ice (cool light) cool-spectrum visual world**: Replace warm parchment tokens and Google Fonts `Newsreader` serif with self-hosted `@fontsource-variable/inter`, `@fontsource-variable/mona-sans`, and `@fontsource-variable/geist-mono`, midnight-indigo surfaces, sapphire/cyan/violet ambient radial aura (`body::before`) that shifts bottom glow to rose when urgent asks are open (`data-queue-tone="urgent"`), and cool glass tinting. Update `DESIGN.md`, PWA icons, and synced `theme-color`.
- **Urgency color coding and strict Open queue sorting (`web/src/lib/urgency.ts`)**: Floating 3x24px urgency capsule, glowing status dot (2.4s ping ring on urgent), tinted kind icon, crisp due countdown chip (`Overdue 2h`, `Due in 45m`, `Sat 11:00`), and strict `Urgent -> earliest dueAt -> oldest askCreatedAt` ordering grouped under `Urgent`, `Due`, and `Waiting` section headers.
- **Trustworthy workspace-scoped left-rail badges (`web/src/lib/badges.ts`)**: Pure `computeRailBadges(snapshot, workspaceFilter)` feeding rolling `GlassCounter` badges in the left rail (with `layoutId="rail-active"` pill), browser tab title, and unit tests. Badges hide at zero, dim to 50% when stale/reconnecting, and match the exact actionable row count of each view's default list.
- **Radical simplification across App, Inbox queue, Workstreams, and Health**:
  - `App.tsx`: Dark default, clean top bar (show `Reconnecting` pill only when SSE disconnects; show crimson health bar ONLY for broken connectors / re-auth needed), remove Sidebar Subscriptions footer.
  - `InboxView.tsx`: Remove buried-turn badges/filters/banners/dividers, remove noisy kind filter chip row, simplify tabs to `Open`, `Later`, `Closed` (no redundant count labels), remove footer keyboard legend, add spring row animations and `layoutId="queue-selected"` highlight.
  - `WorkstreamsView.tsx`: Group into `Blocked on you`, `Running`, `Waiting`, and collapsed `Idle`; remove compaction/quota/failover clutter, 3-column empty placeholders, and tracker table; keep top blocking ask, live PR diagnostics, inline thread peek, and model/lane switcher.
  - `HealthView.tsx`: Remove quota progress bars and batch failover clutter; show calm `"N accounts authenticated"` summary that expands only on `signed_out`, dedicated repair cards for faulty connectors, collapsed passing checks, and tucked Push/Voice/Rules settings.

## Impact
- Affected specs: `command-inbox`
- Affected code: `DESIGN.md`, `web/package.json`, `web/index.html`, `web/public/icon.svg`, `web/public/manifest.json`, `web/src/main.tsx`, `web/src/index.css`, `web/src/lib/urgency.ts`, `web/src/lib/badges.ts`, `web/src/App.tsx`, `web/src/components/InboxView.tsx`, `web/src/components/WorkstreamsView.tsx`, `web/src/components/HealthView.tsx`, `web/src/components/ActivityDrawer.tsx`, `web/src/components/CommandPalette.tsx`, `web/src/components/NewWorkstreamModal.tsx`, `web/src/components/ShortcutsModal.tsx`, `scripts/e2e-smoke.mjs`
