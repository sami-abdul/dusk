# Change: Add T3 Chat UX, Model Effort Picker, Unified Automation Service, Runtime Requests, and QA Hardening

## Why
Daily operation of Command Inbox surfaced seven high-friction gaps across T3 threads, Health monitoring, Comms accuracy, and reliability:

1. Replying inside Command Inbox felt like a blocking form rather than T3's live chat: switching cards dropped in-flight loaders or failure state, and follow-up messages could prematurely close open sign-in or decision cards.
2. Operators could switch providers and models but could not view or change per-model effort or thinking levels (`effort`, `reasoningEffort`, `thought_level`) that T3 natively exposes.
3. Native T3 runtime requests (`secret_request`, `user_input_request`, `approval_request`) such as AWS device-code sign-in cards in T3 were invisible in `Needs you`.
4. Recurring agent heartbeat turns and refreshed sign-in prompts accumulated duplicate cards in the same thread, merged PR asks lingered, historical vault backfill notes and teammate-handled group chats inflated Comms waiting counts, and degraded connectors did not automatically file sign-in or repair asks under `Needs you`.
5. Action controls such as one-tap tracker triage (`Tomorrow` / `Close`), card header actions, and redundant `Decisions` sections on tracker triage cards lacked immediate loading and confirmation feedback, and notification toasts lacked direct clickable card links.
6. The Health left-rail badge did not match degraded or unchecked connectors shown in the Health banner, and corrupt or empty health status reads could clear active faults or abort sync.
7. Cross-view browser QA uncovered edge cases in draft persistence across navigation, missing deep-link targets, stale-tab dispatch races, 504/network recovery, workspace-scoped suppression rules, T3 query coverage limits, deadline timezone parsing, and modal focus containment.

## What Changes
- **True T3 Chat Experience & Persistent Outbox**: Immediate optimistic chat bubbles (`queued`, `sending`, `sent`, `failed`) persisted per card across card switches, live queue row badges (`Sending`, `queued`, `Send failed`), FIFO dispatch, 2-second live thread polling (`Agent is working...`), composer edge banners (`offline`, `reconnecting`, `limited`, `signed_out`), and smart keep-open behavior for sign-ins, drafts, open decisions, and clarification questions.
- **T3-Parity Model, Provider & Effort Picker**: Live `GET /api/providers/catalog` endpoint reading configured T3 provider instances, short badges, accent colors, and per-model effort options; 3-column `ModelEffortPicker` wired into `PromptComposer`, `WorkstreamsView`, `NewWorkstreamModal`, and `AutomationSettingsView`; `t3 thread configure --option` and `t3 thread start --option` dispatch support.
- **T3 Pending Runtime Requests**: SQLite read-only collector for open `secret_request`, `user_input_request`, and `approval_request` turn items, sanctioned public sign-in link unmasking via `t3 thread show --json`, `SecretRequestBanner` keeping native T3 approvals distinct from chat sends, and automatic resolution on completion or cancellation.
- **Unified Extensible Background Automation Service & Settings View**: Single persisted settings panel (`Settings` nav item and `GET/PATCH /api/automation/settings`, `POST /api/automation/run`) choosing one subscription, model, effort, and schedule interval for modular maintenance tasks: `reconcile_cards` (same-thread dedup + merged/closed PR closure + optional structured-JSON LLM dedup), `reconcile_comms` (deterministic backfill/bridge/teammate tightening + optional LLM verification), and `triage_degraded_health` (distinguishes transient 429 from auth/connector faults, files deduplicated Urgent cards, auto-resolves on recovery).
- **Button Feedback, Clickable Card Toasts, and Health Rail Parity**: `useActionFeedback` spinners and confirmation pills on tracker triage and header actions, redundant tracker `Decisions` suppression, `CardGlassToaster` with clickable **Open card** button alongside `Undo`, and 1:1 Health rail badge parity (crimson for outages/sign-ins, amber for degraded/unchecked).
- **Cross-View Reliability & QA Hardening**: Persistent scoped drafts/files/voice transcripts across card/tab/workspace switches, explicit missing-target notices, `/reply` open-status and idempotency guards, workspace-scoped hide rules, `(threadId, contact)` draft confirmation matching with `expectedBodyHash`, widened T3 SQL coverage, AM/PM and UTC deadline fixes, remaining-decision rank recalculation, resilient partial/corrupt health reads, accessible tabpanels, and modal focus traps.

## Impact
- Affected specs: `command-inbox`
- Affected code: `server/src/` (collectors, services, actions, db, sync, routes, tests) and `web/src/` (App, Inbox, Workstreams, Comms, Health, Settings, composer, chat, hooks, lib, tests)
- Stock vendored `web/src/components/liquid-glass/` and `web/src/components/ui/` remain completely untouched.
