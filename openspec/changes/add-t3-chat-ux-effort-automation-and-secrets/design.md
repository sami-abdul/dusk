# Design: T3 Chat UX, Effort Picker, Unified Automation Service, Runtime Requests, and QA Hardening

## Architecture Decisions

### 1. Dynamic Provider Catalog and Model Effort Dispatch
- `server/src/services/provider-catalog.ts` reads `~/.t3/userdata/settings.json` (or configured `t3SettingsPath`) and merges live subscription telemetry (`canServe`, `state`, `fiveHourPct`, `sevenDayPct`, reset times) into `GET /api/providers/catalog`.
- Each enabled provider instance exposes `providerInstanceId`, `driver`, `displayName`, `shortBadge`, `accentColor`, `status`, and per-model `options` (`effort` for Claude, `reasoningEffort` for Codex, `thought_level` for Antigravity).
- `server/src/actions/t3-dispatch.ts` validates option keys and values strictly against safe character sets and dispatches `--option <id>=<value>` via `execFile('t3', ...)` with zero shell interpolation.
- `web/src/components/composer/ModelEffortPicker.tsx` renders the 3-column T3-parity picker (`popover` and `inline` modes) and falls back cleanly to subscription-derived defaults if the catalog is unavailable.

### 2. Persistent Optimistic Chat Queue and Unconfirmed Delivery Safety
- `web/src/components/composer/useMessageQueue.ts` stores per-card outbox entries in a module-level map (`outboxByCard`) with subscriber notifications (`useCardOutboxBadges`) so queue rows show live `Sending`, `N queued`, and `Send failed` badges even after the operator moves to another card.
- Dispatches run strictly FIFO per card and carry a unique `clientRequestId` for server-side idempotency.
- On `504` or network drop (`status === 0`), uncertain deliveries hand off to the persistent `sessionStorage`-backed `UnconfirmedSend` banner (`Verify`, `Retry`, `Dismiss`), preventing blind duplicate sends across reloads.
- `useCardReply.ts` preserves staged uploads and lane switches across card switches in `draft-store.ts`, keeps unresolved `auth_grant`, `outbound_draft`, multi-decision, and clarification replies open (`markDone: false`), and explicitly blocks sends on cards with no linked T3 thread.

### 3. Native T3 Runtime Requests
- `server/src/collectors/t3-runtime-requests.ts` queries `orchestration_v2_projection_turn_items` read-only for waiting/pending `secret_request`, `user_input_request`, and `approval_request` rows on non-excluded user-opened threads.
- `server/src/collectors/t3-sign-in-links.ts` recovers uniquely matching public authorization URLs via sanctioned `t3 thread show --json` when masked in history, failing closed on ambiguity.
- `web/src/components/inbox/SecretRequestBanner.tsx` renders device codes, sign-in links, and explicit T3 deep-links while keeping native T3 `approval_request` prompts distinct from chat sends so operators are never misled into thinking a thread message approves a native T3 tool prompt.

### 4. Unified Extensible Automation Service
- `server/src/services/automation.ts` registers modular tasks behind one persisted `kv_meta` configuration (`enabled`, `provider`, `model`, `effort`, `intervalMinutes`, per-task toggles, per-task last status/summary/error, and bounded 20-entry `recentRuns` history).
- `server/src/services/automation-llm.ts` runs strictly read-only structured-JSON CLI invocations (`claude --print --output-format json --json-schema ... --tools ""` or `codex exec --ephemeral --sandbox read-only --output-schema ...`) using the configured subscription's resolved home directory (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`), 45-second timeout, and strict Zod output validation.
- Deterministic passes run safely even without an LLM configured:
  - `reconcile_cards` (`card-dedup.ts`): collapses same-thread refreshed sign-in duplicates (preserving distinct accounts/providers), supersedes older duplicate heartbeat asks subsumed by a newer consolidated turn, and reconciles asks whose tracked PR (`owner/repo#N`) reached `MERGED` or `CLOSED`.
  - `reconcile_comms`: classifies archive backfills, WhatsApp bridge stubs, narrative completions, explicit non-waiting closures, exact operator-name boundaries, and teammate-handled group chats; reopens archived conversations based on latest event identity rather than preview text.
  - `triage_degraded_health`: classifies degraded/unchecked/broken connectors and signed-out subscriptions, skips transient HTTP 429 rate limits, files deduplicated Urgent cards (`auto-health:<key>`), and auto-resolves them once connectors recover to `ok`.

### 5. Health Resilience, Scoped Persistence, and UI Accessibility
- Health collectors preserve existing unresolved alerts when status files are unreadable, corrupt, or empty without positive healthy evidence, and coerce optional reset timestamps (`undefined` -> `null`) before SQLite binding.
- `CardGlassToaster.tsx` wraps stock `GlassToaster` without editing `web/src/components/liquid-glass/` to attach a clickable **Open card** jump button alongside `Undo`.
- `web/src/lib/draft-store.ts` persists outbound draft edits and Comms revision notes across card/tab/view/workspace switches keyed by workspace, record ID, and source body hash.
- `web/src/hooks/useFocusTrap.ts` traps focus inside open modals and drawers; queue and comms tabs wire valid `role="tabpanel"` IDs matching `@fluid` `Tabs` `aria-controls`.
