# Dusk: Product Context

## Problem

Running multiple long-lived AI coding-agent HQ threads across several subscriptions, issue trackers, and external communication channels produces high notification noise and buried human asks. Routine turn completions drown out genuine decisions, status polls eat hours every day, and silent connector or login failures go unnoticed until work stalls.

## Product Purpose

Dusk is a calm, decision-first control plane over unmodified T3 Code servers. Instead of hunting through dozens of chat threads, one operator works through a single ranked queue of unresolved asks, sees which review each workstream waits on, reviews outbound message drafts before sending, monitors connectors and subscriptions out-of-band, and dispatches replies or account switches directly back into T3 threads.

## Primary User & Use Scene

- Solo technical founder / engineering lead supervising multiple concurrent coding-agent workstreams across several model subscriptions (Claude, Codex, Antigravity) from desktop web (v1) and later mobile (v2).
- Used in focused triage windows throughout the day (morning startup, midday sweeps, evening wrap-up) in both daylight and late-night low-light environments.

## Core Surfaces (v1)

1. **Needs You (Decision Inbox):** Ranked, deduplicated queue of unresolved human asks, auth/grant prompts, PR review gates, connector breakages, and tracker triage batches. Later agent turns update cards in place and never bury an open ask. Keyboard-first (`J`/`K`, `Enter`, `R`, `E`, `P`, `X`, hold `Space` for voice).
2. **Workstreams (Issues and Reviews):** The operator's Plane and Linear projects, each opening to its issues with live states, assignees and the person every pull request waits on. It shows no T3 threads. Threads that wait on the operator are in Needs You.
3. **Comms:** One row per person over all channels, with whose turn it is and since when. Beside it the conversation with that person, the agent's draft or a reply (always human-confirmed before send), and a panel with what is open on both sides, calls and linked work. Strictly isolated by workspace (`workspace` boundaries never cross-contaminate).
4. **Health:** One sentence that is true, or the list of what needs a look, each with what it means and the button to the fix. Green only for what was read and is good. Under it every machine with how it is reached, the connected tools, the plans of T3 with what is left, and the memory of the computer. A strip over the other pages names the worst fault.
5. **Preference Memory:** Explicit learning loop on priority (`P`) and hide (`X` with optional "why didn't this need you?" rule) that filters future noise and tunes ranking.
6. **Workspaces:** The operator chooses which areas of work appear and can move a workstream from one to another. A hidden workspace keeps syncing and running in the background.

## Non-Goals (v1)

- Forking T3 Code or rebuilding coding-agent runtimes.
- Unattended outbound messaging to external contacts.
- Native mobile app, multi-host mini sync, Cloudflare Tunnel fallback, and multi-user Team Mode (all deferred cleanly to v2, with workspace isolation already modeled in the v1 schema).
