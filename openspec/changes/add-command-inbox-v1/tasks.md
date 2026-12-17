# Tasks: Command Inbox v1

## 1. Repository & OpenSpec Foundation
- [x] 1.1 Create private repo `sami-abdul/command-inbox`, initialize git and OpenSpec, and write `CLAUDE.md`, `PRODUCT.md`, and `DESIGN.md`
- [ ] 1.2 Validate OpenSpec change `add-command-inbox-v1 --strict` and commit baseline on `main`, then branch `feat/command-inbox-v1`

## 2. Backend Control Plane (`server/`)
- [ ] 2.1 Set up TypeScript + Fastify server, SQLite schema (`node:sqlite`), workspace config loader, and SSE event hub
- [ ] 2.2 Implement T3 thread and anti-burial `NEEDS YOU` collector (via read-only `t3-history sql`, respecting exclusion filters)
- [ ] 2.3 Implement out-of-band health, `t3-watch`, vault connector freshness, and subscription usage/routing collectors
- [ ] 2.4 Implement Comms & Drafts collector (vault WhatsApp/Missive logs + T3 draft extraction) and Tracker collector (Linear GraphQL + Plane REST + GitHub PRs)
- [ ] 2.5 Implement T3 action dispatcher (`t3 thread send`, `t3 thread configure`), tracker triage mutations, preference/priority learning engine, and Tier-1 VAPID Web Push service
- [ ] 2.6 Set up `uv`-managed local `faster-whisper` voice transcription service (`voice/`) and `/api/voice/transcribe` endpoint
- [ ] 2.7 Write Vitest unit and integration tests covering anti-burial state machine, preference learning, Tier-1 push filtering, health alert transitions, and API routes

## 3. Web Frontend (`web/`)
- [ ] 3.1 Scaffold Vite + React 19 + Tailwind CSS v4 app with `@/` alias, `Inter` (variable `opsz`), `Newsreader`, and `IBM Plex Mono`
- [ ] 3.2 Install Fluid Functionalism primitives (`@fluid` springs, fluid hover, font-weight, motion config) and verbatim Liquid Glass components (`slide-to-confirm`, `action-button`, `button-group`, `tabs`, `date-reel`, `toast`)
- [ ] 3.3 Build App Shell, Out-of-Band Health Strip, Workspace GlassTabs, Keyboard Shortcut Engine (`J`/`K`/`Enter`/`R`/`E`/`P`/`X`/`Space`/`⌘K`), and Light/Dark theme toggle
- [ ] 3.4 Build `Needs You` Decision Inbox view (ranked queue + active decision pane + floating `GlassButtonGroup` action bar + hold-to-talk voice recorder + `GlassSlideToConfirm` outbound/merge gates + hide-reason learning modal)
- [ ] 3.5 Build `Workstreams` Holistic Board (Blocked on Me / Waiting on Others / Running columns, active account & lane controls, open PRs, T3 deep-links)
- [ ] 3.6 Build `Comms & Drafts` view (Inbound, Pending Drafts with human-confirm gate, Waiting on External) and `Health & Subscriptions` view (live connector matrix, quota bars, 1-tap thread account switcher, preference rules drawer, Web Push opt-in)
- [ ] 3.7 Add Web Push Service Worker (`public/sw.js`) and PWA manifest

## 4. Verification & Live Deployment
- [ ] 4.1 Run backend tests, frontend typecheck/build, and voice worker smoke test
- [ ] 4.2 Create local runtime workspace config at `~/.config/command-inbox/workspaces.json` (outside git) and verify live ingestion against Leviathan data
- [ ] 4.3 Visually inspect rendered desktop and mobile viewports with `impeccable shot` / Playwright and polish any layout, contrast, or state issues
- [ ] 4.4 Install and start `command-inbox.service` (systemd user unit) on `127.0.0.1:8470` and configure Tailscale Serve HTTPS on `https://leviathan.tail5ed0f2.ts.net:8471`
- [ ] 4.5 Push `feat/command-inbox-v1`, open PR with screenshots and verification output, and run code review checks
