# Proposal: Build Command Inbox v1

## Why

Supervising multiple concurrent coding-agent workstreams through raw T3 Code chat threads causes four operational failures measured over the past 30 days:
1. Over half of agent `NEEDS YOU` asks get buried by subsequent worker turns, heartbeats, or webhooks before the operator sees them.
2. Routine turn-completion notifications drown out real human blockers, forcing repeated manual status polls across separate HQ threads.
3. Monitoring and digest summaries hosted inside T3 chat threads are read-only, stale, and vulnerable to circular failure when a thread is settled.
4. External communication drafts, issue tracker upkeep, subscription quotas, and connector health live across disconnected tools with no single priority-ranked surface.

## What Changes

Build `command-inbox` v1 as a standalone local control plane and desktop-first responsive web application running on the primary agent host behind Tailscale Serve HTTPS:

- **Control Plane Backend (`server/`):** Fastify + TypeScript service with its own SQLite database (`node:sqlite`), live SSE stream, and read-only collectors for T3 thread history (`t3-history`), subscription usage/routing state, host/connector health (`fleet-health`, `t3-watch`, vault sync state), local conversation logs/drafts, and configured issue trackers (Linear and Plane).
- **Anti-Burial Inbox Engine:** Deduplicates `NEEDS YOU` blocks, failed runs, connector breaks, auth prompts, and tracker triage items into persistent Inbox Cards that survive later agent turns in the same thread and track how many turns occurred after the ask.
- **Direct Action Dispatch:** Replies, default approvals, lane changes, and live provider/model switches dispatch through the official local `t3 thread send` and `t3 thread configure` CLI commands. Outbound external message drafts always require explicit human confirmation and never auto-send.
- **Local Voice-to-Text (`voice/`):** `uv`-managed Python `faster-whisper` endpoint enabling hold-to-talk voice replies from the browser with zero cloud transcription cost.
- **Tier-1 Web Push:** Local VAPID Web Push subscriptions that notify only on new unresolved human blockers, broken connectors/accounts, or urgent inbound items, never on routine turn completions.
- **Preference & Priority Memory:** Interactive priority adjustments and hide reasons persist as structured filtering/ranking rules.
- **Web Frontend (`web/`):** React 19 + Tailwind CSS v4 UI combining Impeccable Operate-mode restraint, Fluid Functionalism motion/hover primitives, and selective verbatim Liquid Glass tactile controls across four surfaces: Needs You, Workstreams, Comms & Drafts, and Health & Subscriptions.

## Out of Scope (v2)

- Native mobile app (Expo / React Native).
- Multi-user Team Mode and role-based access control (workspace isolation columns are modeled in v1).
- Cloudflare Tunnel + Access fallback routing.
- Multi-host collection and dispatch for secondary machines.

## Impact

- New private repository `sami-abdul/command-inbox` at `/home/agent/Projects/command-inbox`.
- Local systemd user service `command-inbox.service` listening on `127.0.0.1:8470`, proxied over Tailscale Serve at `https://leviathan.tail5ed0f2.ts.net:8471`.
- Zero modifications to T3 Code server binaries, T3 SQLite database schema, or existing vault pipelines.
