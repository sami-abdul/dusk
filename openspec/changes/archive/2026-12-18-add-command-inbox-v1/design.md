# Design: Command Inbox v1

## Architecture Overview

```
[Stock T3 Server :3773] <--- t3 thread send / configure ---+
  | (read-only via t3-history sql)                         |
[wattson-t3 health/usage JSON]                             |
[t3-watch CLI]                                             v
[Vault sync state & comms logs] ---> [Command Inbox Server :8470] ---> [SQLite State DB]
[Linear GraphQL / Plane REST]            |         |         |
                                         |         |         +---> [Local faster-whisper (uv)]
                                         |         +-------------> [Tier-1 Web Push (VAPID)]
                                         v (SSE + REST)
                            [Tailscale Serve HTTPS :8471]
                                         |
                            [React 19 Web App (Desktop/PWA)]
```

## Key Technical Decisions

1. **Read-Only Ingestion, Official CLI Dispatch:** Collectors read T3 state strictly through `t3-history sql` (which enforces read-only queries and masks token-shaped strings). All writes back to T3 go through `t3 thread send <id> -` (stdin pipe, no shell interpolation) and `t3 thread configure <id> --provider <p> --model <m>`.
2. **Runtime Config Outside Git:** Workspace routing rules (mapping T3 projects/threads, tracker teams, and local vault directories into isolated workspaces `workspace-a`, `workspace-b`, `personal`) are loaded from `~/.config/command-inbox/workspaces.json` with safe synthetic defaults when absent. No private client or person names are hardcoded in source control.
3. **Anti-Burial Card State Machine:** Each extracted ask produces a stable `fingerprint` (thread + normalized ask summary). Card statuses are `open`, `snoozed`, `done`, `hidden`. When a collector sees new agent turns after `created_at` without an intervening human reply or explicit card resolution, it increments `buried_turns` rather than dropping the card. When a human reply arrives in T3 after the ask timestamp, the card auto-transitions to `done` (reason: `answered_in_t3`).
4. **Out-of-Band Health Collector:** Reads `wattson-t3` health/usage files, `t3-watch status`, vault `source-sync-state.json`, and local host metrics directly on a 30-second timer inside `command-inbox.service`. Settling any T3 thread cannot disable health alerts.
5. **Human-Confirm Outbound Gate:** Outbound comms drafts live in `comms_items` with `direction = 'outbound_draft'` and `state = 'pending_review'`. The UI requires `GlassSlideToConfirm` to mark a draft approved/copied or dispatch a revision request back to the agent thread. The backend exposes no external send endpoint for WhatsApp, email, or Missive.
6. **Preference Learning Engine:** Priority overrides (`urgent`, `high`, `normal`, `low`) and hide reasons create records in `preference_rules` (`rule_type`: `boost` | `demote` | `suppress`, `match_field`: `thread_id` | `source` | `sender` | `keyword`, `reason`). Every sync pass computes `score = base_priority_weight + sum(matching_rule_deltas)` and hides cards matching active `suppress` rules while keeping them inspectable under Hidden.
7. **Voice Transcription:** `POST /api/voice/transcribe` accepts multipart or raw `audio/webm`/`audio/ogg`/`audio/wav` bytes, normalizes to 16kHz mono WAV with `ffmpeg`, and sends it to a warm local `faster-whisper` Python worker (`voice/worker.py`, model `base.en` / `small` int8 on CPU) managed under `uv`.
8. **Frontend Craft:** React 19 + Vite + Tailwind CSS v4 + `@/` alias. Fluid Functionalism handles motion tokens, gliding hover highlights, and zero-reflow active weights inside `<MotionConfig reducedMotion="user">`. Liquid Glass components are installed via `npx shadcn@4.24.1` into `web/src/components/liquid-glass/` and left byte-for-byte untouched.
