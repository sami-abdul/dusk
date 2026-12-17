# Command Inbox

Decision-first control plane and triage inbox sitting over unmodified T3 Code servers, host health probes, issue trackers, and local message logs.

## What v1 Includes

- **Anti-Burial `Needs You` Inbox:** Deduplicates unresolved `NEEDS YOU` closing blocks, failed runs, connector breaks, auth/grant requests, outbound draft approvals, and due tracker batches into persistent cards that stay open even when later worker turns or heartbeats land in the same T3 thread.
- **Direct T3 Dispatch & Account Switching:** Sends replies, voice-transcribed decisions, lane switches (`min` / `max`), and live provider/model swaps through the official local `t3 thread send` and `t3 thread configure` CLI commands.
- **Holistic Workstreams Board:** Shows every active workstream grouped by workspace isolation boundary with explicit **Blocked on Me**, **Waiting on Others**, and **Running** buckets, open PRs, and compaction risk flags.
- **Human-Confirm Comms & Drafts:** Surfaces inbound logs and pending outbound drafts with a deliberate `GlassSlideToConfirm` gate and never sends external messages unattended.
- **Out-of-Band Health & Subscriptions:** Monitors connectors, `t3-watch`, host units, and subscription quotas independently of T3 threads so settling any chat thread cannot silence alerts.
- **Local Voice Replies:** Hold `Space` (or click Mic) to transcribe replies locally via `faster-whisper` under `uv`, with zero cloud audio uploads.
- **Tier-1 Web Push & Preference Memory:** Local VAPID Web Push notifies only on unresolved human blockers or broken connectors (never routine turn completions), while priority overrides (`P`) and hide reasons (`X`) persist as editable rules.

## Stack

- **Backend (`server/`):** Node 24 (`node:sqlite`), Fastify, TypeScript, Zod, `web-push`, Vitest.
- **Frontend (`web/`):** React 19, Vite, Tailwind CSS v4, Fluid Functionalism (`@fluid` springs, fluid hover, ghost-span font weights), verbatim Liquid Glass WebGL2 controls (`web/src/components/liquid-glass/`), and Impeccable Operate mode restraint.
- **Voice (`voice/`):** `uv`-managed Python `faster-whisper` helper (`base.en` int8 on CPU).

## Local Commands

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm start
```

Runtime workspace routing lives outside git at `~/.config/command-inbox/workspaces.json`.

## Keyboard Shortcuts

- `J` / `K` or `↑` / `↓`: Move through `Needs You` queue
- `R`: Open reply composer
- Hold `Space`: Record local voice reply (`faster-whisper`)
- `E`: Mark active card done (with Undo)
- `P`: Change priority (learns preference rule)
- `X`: Hide card and optionally save suppression rule
- `⌘K` / `Ctrl+K`: Multi-source command palette
