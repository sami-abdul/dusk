# Technical Design: Nocturne Design System, Urgency Coding, Simplification, and Rail Badges

## Context
Command Inbox needs an ambitious, unmistakable visual identity ("Nocturne" dark default + "Ice" cool light) paired with strict information hierarchy, trustworthy workspace-scoped attention badges, and purposeful spring motion that obeys `prefers-reduced-motion`.

## Decisions

### 1. Visual World ("Nocturne" Dark Default + "Ice" Cool Light)
- Default theme resolution order: `?theme=dark|light` URL override -> saved `localStorage` choice -> **dark (`Nocturne`) default**.
- Self-hosted variable fonts imported in `web/src/main.tsx`:
  - `@fontsource-variable/inter/opsz.css` (UI and body)
  - `@fontsource-variable/mona-sans/wdth.css` (display headings, view titles, empty states)
  - `@fontsource-variable/geist-mono` (counters, timestamps, keyboard hints)
- Remove Google Fonts CDN `<link>` from `web/index.html` and delete `Newsreader` serif / `.font-editorial`.
- Ambient cool radial aura on `body::before` (`--aura-1` sapphire, `--aura-2` violet, `--aura-3` cyan) gives Liquid Glass surfaces real color to refract; `:root[data-queue-tone="urgent"]` shifts `--aura-3` to `--u-urgent-soft` while urgent asks remain open.
- Sync `<meta name="theme-color">` to `#070A13` (Nocturne dark) and `#F2F5FC` (Ice light).

### 2. Urgency Color System & Strict Queue Sorting (`web/src/lib/urgency.ts`)
- Four urgency tiers with WCAG-AA contrast in both Nocturne and Ice:
  - `urgent` (`--u-urgent` / `--u-urgent-ink` crimson-rose): floating 3x24px capsule, 8px glowing dot with 2.4s ping ring, tinted kind icon, soft `"Urgent"` pill.
  - `high` (`--u-high` / `--u-high-ink` amber): floating 3x24px capsule, 8px static glowing dot, tinted kind icon.
  - `normal` (`--u-normal` ice-blue): subtle 3x24px capsule at 60%, 6px dot.
  - `low` (`--u-low` slate): 6px muted dot, no capsule.
- Due countdown chip (`formatDueChip(card, now)`):
  - Overdue -> crimson (`Overdue 2h`)
  - Due within 24h -> amber (`Due in 45m`, `Due in 3h`)
  - Later -> neutral (`Sat 11:00`, `20 Dec`)
  - No deadline -> no chip.
- Strict Open queue comparator (`sortOpenCards`):
  1. `priority === 'urgent'` first (`0` vs `1`)
  2. Earliest valid `dueAt` ascending (`Infinity` if none)
  3. Oldest `askCreatedAt` ascending (longest elapsed wait first)
  4. `id.localeCompare` tie-breaker.
- Grouped under clean section labels: `Urgent`, `Due`, `Waiting`.

### 3. Pure Workspace-Scoped Rail Badges (`web/src/lib/badges.ts`)
- `computeRailBadges(snapshot, workspaceFilter)` returns `{ inbox, workstreams, comms, health }` with `{ count, tone }`:
  - **Needs you (`inbox`)**: open cards matching workspaceFilter (`crimson` if any urgent, `amber` if any due within 24h, else `cobalt`).
  - **Workstreams (`workstreams`)**: workstreams matching workspaceFilter with `status === 'needs_you' || status === 'failed'` (`crimson` if any failed, else `amber`).
  - **Comms (`comms`)**: full-table `counts.commsActionableByWorkspace` summed for workspaceFilter (falling back to client computation over `snapshot.comms` when absent), tone `cobalt`.
  - **Health (`health`)**: global `counts.healthIssues` (faulty connectors + signed-out subscriptions only), tone `crimson`.
- Zero hides the badge; stale (>5m) or SSE-disconnected dims badges to 50%.
- Rendered via Liquid Glass `GlassCounter` with spring digit roll, beside `layoutId="rail-active"` active navigation pill.

### 4. Radical Simplification of Views
- **App chrome**: Remove Subscriptions footer in sidebar, remove permanent hostname/synced-ago clutter, show `Reconnecting` pill only when SSE disconnects, keep Search (`⌘K`), Activity, Sync, and Theme controls crisp and unobtrusive, and display the crimson alert strip ONLY when `counts.healthIssues > 0`.
- **Inbox queue**: Remove buried-turn counts, filters, pills, and dividers; remove kind filter chip row; rename status tabs to `Open`, `Later`, `Closed` without redundant counts; remove keyboard footer legend; animate row exits/entries and gliding `layoutId="queue-selected"` highlight.
- **Workstreams**: Group into `Blocked on you`, `Running`, `Waiting`, and collapsed `Idle`; remove 4-stat header strip, compaction risk pill, quota/failover chips, 3-column empty placeholders, and tracker table; show concise model + relative activity, top blocking ask, live PR badges, inline thread peek, and compact model/lane switcher.
- **Health**: Show calm `"N accounts authenticated"` header (expanding only if any account is `signed_out`), prominent repair cards for broken connectors, collapsed passing checks, uncolored disclosure for fleet notes, and tucked Push/Voice/Rules settings panel.
